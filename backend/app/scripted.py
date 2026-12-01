"""A deterministic, rule-based stand-in for a model (no AI involved).

Used by the test suite and by LLM_MODE=scripted so the organisation's machinery
(routing, permissions, approvals, reviews, QA loops, deployment, recovery) can be
exercised without an API key. It follows a fixed script per task kind, reading
the conversation to see what it has already done. The work it produces is real
(files are written, tests run, a release is deployed) but small and canned:
a minimal Python shop core, not a product. It also misbehaves on purpose once
each — a malformed tool call, code that fails review, a real bug that QA's tests
catch — so the escalation, review and defect loops get exercised.
"""

import json
import re
import threading
import uuid

from .llm import AuthFailed, Block, LLMResponse, RateLimited, Unavailable, Usage, classify_rejection, price

_once: set[str] = set()
_once_lock = threading.Lock()


def once(key: str) -> bool:
    """True the first time a key is seen in this process."""
    with _once_lock:
        if key in _once:
            return False
        _once.add(key)
        return True


def reset_once() -> None:
    with _once_lock:
        _once.clear()


def _text(content) -> str:
    if isinstance(content, str):
        return content
    out = []
    for b in content:
        if b.get("type") == "text":
            out.append(b.get("text", ""))
        elif b.get("type") == "tool_result":
            c = b.get("content")
            out.append(c if isinstance(c, str) else json.dumps(c))
    return "\n".join(out)


class ScriptedProvider:
    api_style = "scripted"

    def __init__(self, entry: dict):
        self.entry = entry

    def complete(self, *, system, tools, messages, effort, max_tokens, user_tag) -> LLMResponse:
        from .config import settings
        if settings.scripted_delay_s > 0:
            import time
            time.sleep(settings.scripted_delay_s)
        fail = self.entry.get("fail")       # failure injection for tests
        if fail == "rate_limit":
            raise RateLimited("simulated 429", 5)
        if fail == "unavailable":
            raise Unavailable("simulated outage")
        if fail == "auth":
            raise AuthFailed("simulated bad key")
        if fail == "no_credit":
            raise classify_rejection(402, '{"error":{"message":"Insufficient Balance"}}')
        if fail == "afford" and max_tokens > 9000:
            raise classify_rejection(402, "This request requires more credits, or fewer max_tokens. "
                                          "You requested up to 16384 tokens, but can only afford 9420.")
        if fail == "too_large":
            raise classify_rejection(413, "Request too large ... tokens per minute (TPM): Limit 500, Requested 900")
        agent = user_tag.removeprefix("agent-")
        tool_names = {t["name"] for t in tools}
        if "submit_verdict" in tool_names:
            calls = [("submit_verdict", {"passes": True, "score": 8.5, "issues": []})]
        else:
            calls = Script(agent, messages, self.entry["model"]).next_calls()
        blocks = [Block("text", text=f"[scripted {self.entry['model']}] working.")]
        for name, inp in calls:
            blocks.append(Block("tool_use", id="toolu_" + uuid.uuid4().hex[:20], name=name, input=inp))
        chars = len(json.dumps(messages)) + len(json.dumps(system))
        usage = Usage(input_tokens=chars // 4, output_tokens=sum(len(json.dumps(i)) for _, i in calls) // 4 + 40)
        return LLMResponse(content=blocks, stop_reason="tool_use" if calls else "end_turn", usage=usage,
                           model_id=self.entry["id"], provider="scripted", cost_usd=price(self.entry, usage))


class Script:
    def __init__(self, agent: str, messages: list[dict], model: str):
        self.agent = agent
        self.model = model
        self.messages = messages
        self.context = _text(messages[0]["content"])
        m = re.search(r"YOUR TASK (\S+) \((\w+),", self.context)
        self.task_id, self.kind = (m.group(1), m.group(2)) if m else ("?", "other")
        self.calls_made = [b for msg in messages if msg["role"] == "assistant" and isinstance(msg["content"], list)
                           for b in msg["content"] if b.get("type") == "tool_use"]
        self.results = "\n".join(_text(msg["content"]) for msg in messages[1:] if msg["role"] == "user")
        self.last_result = _text(messages[-1]["content"]) if len(messages) > 1 else ""

    def did(self, name: str, **match) -> bool:
        return any(c["name"] == name and "__invalid_json__" not in c["input"]
                   and all(c["input"].get(k) == v for k, v in match.items()) for c in self.calls_made)

    def next_calls(self) -> list[tuple[str, dict]]:
        if "Not accepted yet" in self.last_result and self.did("complete_task"):
            # The script expected to be done; surface it rather than loop.
            return [("raise_blocker", {"reason": "Completion was not accepted: " + self.last_result[:500]})]
        fn = getattr(self, "k_" + self.kind, self.k_other)
        return fn()

    def done(self, summary: str, deliverables: list[str] | None = None):
        return [("complete_task", {"summary": summary, "deliverables": deliverables or []})]

    # ------------------------------------------------------------ stages

    def k_intake(self):
        asked = self.did("ask_client")
        if not asked and "[no-questions]" not in self.context:
            return [("ask_client", {"questions": [
                "Which payment provider should we integrate, and do you have sandbox credentials?",
                "Roughly how many products and simultaneous shoppers should launch support?"]})]
        if not self.did("write_document"):
            return [("search_memory", {"query": "lessons e-commerce"}),
                    ("write_document", {"kind": "requirements", "title": "Requirements", "content": REQUIREMENTS})]
        return self.done("Requirements analysed and documented.", ["doc:requirements"])

    def k_estimate(self):
        if not self.did("write_document"):
            return [("cost_report", {}),
                    ("write_document", {"kind": "estimate", "title": "Cost estimate", "content":
                        "Estimated 18-26 agent tasks. Expected AI cost $4-$12 with cost-aware routing "
                        "(up to $35 if every turn used the premium model). Fits the budget."})]
        return self.done("Estimate written: $4-$12, within budget.", ["doc:estimate"])

    def k_evaluation(self):
        if not self.did("decide_project"):
            return [("decide_project", {"decision": "approve", "rationale": "Clear scope, within budget, all "
                                        "departments available.", "departments": ["Architecture", "Development",
                                                                                  "Quality Assurance", "DevOps",
                                                                                  "Marketing"]})]
        return self.done("Project approved.")

    def k_planning(self):
        created = dict(re.findall(r"Created (T-\d+) \((\w+)\)", self.results))
        ids = {v: k for k, v in created.items()}
        order = ["architecture", "data_model", "backend", "frontend", "qa", "deployment", "marketing"]
        deps = {"architecture": [], "data_model": ["architecture"], "backend": ["architecture", "data_model"],
                "frontend": ["architecture", "backend"], "qa": ["data_model", "backend", "frontend"],
                "deployment": ["qa"], "marketing": []}
        owner = {"architecture": "architect", "data_model": "dba", "backend": "backend", "frontend": "frontend",
                 "qa": "qa", "deployment": "devops", "marketing": "marketing"}
        spec = {
            "architecture": (["doc:architecture"], ["Stack, layout, API contract and security model documented"], "M1 Architecture & Data"),
            "data_model": (["doc:data_model", "file:shop/db.py", "file:tests/test_schema.py"], ["Schema creates on an empty database", "Money stored as integer cents"], "M1 Architecture & Data"),
            "backend": (["file:shop/store.py", "file:tests/test_store.py"], ["Registration, login, products, cart, checkout and admin dashboard implemented", "Unit tests pass"], "M2 Core Backend"),
            "frontend": (["file:web/index.html", "file:web/app.js"], ["Storefront, cart and admin screens call the documented API"], "M3 Frontend"),
            "qa": (["doc:test_plan", "doc:test_report", "file:tests/qa/"], ["Every acceptance criterion has a passing test"], "M4 Quality"),
            "deployment": (["doc:deployment_plan", "file:deploy.json"], ["Staging and production deployments healthy"], "M5 Release"),
            "marketing": (["doc:marketing"], ["Positioning, messages and launch copy written"], "M5 Release"),
        }
        for k in order:
            if k not in ids:
                d, c, m = spec[k]
                return [("create_task", {"title": k.replace("_", " ").title() + " for the shop", "kind": k,
                                         "assignee": owner[k], "description": f"Deliver the {k.replace('_', ' ')} "
                                         "described in the requirements and architecture.", "priority": "high",
                                         "depends_on": [ids[x] for x in deps[k] if x in ids], "deliverables": d,
                                         "completion_criteria": c, "milestone": m})]
        if not self.did("write_document"):
            plan = "\n".join(f"- {ids[k]} {k} → {owner[k]} (after {', '.join(ids[x] for x in deps[k]) or 'start'})"
                             for k in order)
            return [("write_document", {"kind": "plan", "title": "Project plan", "content": "Milestones M1-M5.\n" + plan})]
        return self.done("Plan created with 7 tasks across 5 milestones.", ["doc:plan"])

    def k_architecture(self):
        if not self.did("write_document"):
            return [("write_document", {"kind": "architecture", "title": "Architecture", "content": ARCHITECTURE}),
                    ("record_decision", {"title": "Python standard library core", "decision": "Implement the shop "
                                         "core in Python with sqlite3", "rationale": "Runs and tests in the target "
                                         "runtime with no extra dependencies."})]
        return self.done("Architecture published.", ["doc:architecture"])

    def k_data_model(self):
        if not self.did("write_file"):
            return [("write_document", {"kind": "data_model", "title": "Data model", "content": DATA_MODEL_DOC}),
                    ("write_file", {"path": "shop/__init__.py", "content": ""}),
                    ("write_file", {"path": "shop/db.py", "content": DB_PY}),
                    ("write_file", {"path": "tests/test_schema.py", "content": TEST_SCHEMA})]
        if not self.did("run_command"):
            return [("run_command", {"command": "python -m pytest -q tests/test_schema.py"})]
        return self.done("Schema implemented and tested.", ["file:shop/db.py", "file:tests/test_schema.py"])

    def k_backend(self):
        if self.model == "cheap-mid" and once(f"malformed:{self.kind}"):
            return [("write_file", {"__invalid_json__": '{"path": "shop/store.py", "content": "import'})]
        if not self.did("write_file"):
            return [("write_file", {"path": "shop/store.py", "content": STORE_PY_BUGGY}),
                    ("write_file", {"path": "tests/test_store.py", "content": TEST_STORE})]
        if not self.did("run_command"):
            return [("run_command", {"command": "python -m pytest -q tests"})]
        return self.done("Store service implemented; unit tests pass.", ["file:shop/store.py", "file:tests/test_store.py"])

    def k_bugfix(self):
        if not self.did("write_file"):
            return [("write_file", {"path": "shop/store.py", "content": STORE_PY_FIXED})]
        if not self.did("run_command"):
            return [("run_command", {"command": "python -m pytest -q"})]
        return self.done("Quantity validation added; the QA regression test now passes.", ["file:shop/store.py"])

    def k_frontend(self):
        fixing = "requested changes" in self.context or "requested changes" in self.results
        if not self.did("write_file"):
            return [("write_file", {"path": "web/index.html", "content": INDEX_HTML}),
                    ("write_file", {"path": "web/app.js", "content": APP_JS if fixing else APP_JS_FIRST})]
        return self.done("Storefront, cart and admin screens built.", ["file:web/index.html", "file:web/app.js"])

    def k_review(self):
        m = re.search(r"Related task (T-\d+) \((\w+)", self.context)
        parent_kind = m.group(2) if m else ""
        if not self.did("run_command"):
            return [("list_files", {}), ("run_command", {"command": "python -m pytest -q"})]
        if not self.did("review_work"):
            if parent_kind == "frontend" and once("reject-frontend"):
                return [("review_work", {"verdict": "request_changes", "summary": "The cart screen does not "
                                         "escape product names.", "issues": [
                                             "web/app.js: product names are inserted with innerHTML; use textContent "
                                             "to prevent stored XSS"]})]
            return [("review_work", {"verdict": "approve", "summary": "Meets the completion criteria; tests pass."})]
        return self.done("Review recorded.")

    def k_qa(self):
        cycle2 = "QA cycle" in self.context
        if not self.did("write_file") and not cycle2:
            return [("write_document", {"kind": "test_plan", "title": "Test plan", "content": TEST_PLAN}),
                    ("write_file", {"path": "tests/qa/test_acceptance.py", "content": TEST_QA})]
        if not self.did("run_command"):
            return [("run_command", {"command": "python -m pytest -q"})]
        failing = re.search(r"exit code [^0]", self.results) is not None
        if failing and not self.did("report_defect"):
            return [("report_defect", {"title": "Cart accepts zero or negative quantities", "assignee": "backend",
                                       "severity": "high",
                                       "steps_to_reproduce": "add_to_cart(customer, product, -3)",
                                       "expected": "ValueError, cart unchanged",
                                       "actual": "A cart line with quantity -3 is stored, lowering the order total"}),
                    ("write_document", {"kind": "test_report", "title": "Test report",
                                        "content": "AC-3 FAILS: negative quantities accepted (defect reported). "
                                                   "All other criteria pass."})]
        if not failing and not self.did("write_document", kind="test_report"):
            return [("write_document", {"kind": "test_report", "title": "Test report",
                                        "content": "All acceptance criteria AC-1..AC-6 pass, including the "
                                                   "regression test for negative quantities."})]
        return self.done("QA cycle complete." + (" Defect reported." if failing else " All criteria pass."),
                         ["doc:test_plan", "doc:test_report", "file:tests/qa/"])

    def k_final_qa(self):
        if not self.did("run_command"):
            return [("run_command", {"command": "python -m pytest -q"})]
        if not self.did("write_document"):
            return [("write_document", {"kind": "test_report", "title": "Final quality report",
                                        "content": "Full suite passes. AC-1..AC-6: pass."})]
        return self.done("Final quality report written.", ["doc:test_report"])

    def k_deployment(self):
        if not self.did("write_file"):
            return [("write_file", {"path": "deploy.json", "content": json.dumps(
                        {"start": "python -m shop", "smoke": "python -m pytest -q", "env": {"SHOP_ENV": "production"}},
                        indent=2)}),
                    ("write_document", {"kind": "deployment_plan", "title": "Deployment plan", "content":
                        "Environments: staging, production. Package the workspace, install, run the smoke suite, "
                        "roll back automatically if unhealthy. Production requires human approval."})]
        if not self.did("deploy", environment="staging"):
            return [("deploy", {"environment": "staging", "version": "1.0.0"})]
        if not self.did("deploy", environment="production"):
            return [("deploy", {"environment": "production", "version": "1.0.0"})]
        if "REJECTED" in self.results:
            return [("raise_blocker", {"reason": "Production deployment was rejected.",
                                       "needed": "A decision on when production may be deployed."})]
        if not self.did("check_health"):
            return [("check_health", {"environment": "production"})]
        return self.done("Version 1.0.0 is live in production and healthy.", ["doc:deployment_plan", "file:deploy.json"])

    def k_marketing(self):
        if not self.did("write_document"):
            return [("write_document", {"kind": "marketing", "title": "Launch marketing plan",
                                        "content": "Positioning: the simplest way for small brands to sell online.\n"
                                                   "Channels: email list, social, partner newsletters.\n"
                                                   "Headline: Open your store this afternoon."})]
        return self.done("Marketing plan written.", ["doc:marketing"])

    def k_final_arch_review(self):
        if not self.did("write_document"):
            return [("list_files", {}),
                    ("write_document", {"kind": "architecture_review", "title": "Architecture review",
                                        "content": "Implementation conforms to the architecture. No deviations."})]
        return self.done("Architecture review written.", ["doc:architecture_review"])

    def k_delivery_verify(self):
        if not self.did("write_document"):
            return [("list_tasks", {}),
                    ("write_document", {"kind": "delivery", "title": "Delivery report",
                                        "content": "All milestones complete. Run: python -m pytest -q. "
                                                   "Known limitation: payments use the sandbox gateway."}),
                    ("write_document", {"kind": "lessons", "title": "Lessons: e-commerce MVP", "scope": "organisation",
                                        "content": "Validate quantities and money server-side from the first "
                                                   "iteration; QA caught negative cart quantities."})]
        return self.done("Milestones verified; delivery report and lessons written.", ["doc:delivery", "doc:lessons"])

    def k_final_approval(self):
        if not self.did("approve_delivery"):
            return [("approve_delivery", {"decision": "approve", "notes": "Acceptance criteria met; QA and "
                                          "architecture reviews are clean."})]
        return self.done("Delivery approved.")

    def k_approval_review(self):
        m = re.search(r"approval_id (A-\d+)", self.context)
        if m and not self.did("decide_approval"):
            return [("decide_approval", {"approval_id": m.group(1), "decision": "approve",
                                         "note": "Consistent with the requirements."})]
        return self.done("Approval decided.")

    def k_blocker_resolution(self):
        m = re.search(r"Task (T-\d+)", self.context)
        if m and not self.did("update_task"):
            return [("update_task", {"task_id": m.group(1), "status": "assigned",
                                     "note": "Proceed with the documented assumptions."})]
        return self.done("Blocker resolved.")

    def k_conflict(self):
        if not self.did("record_decision"):
            return [("record_decision", {"title": "Conflict resolution", "decision": "Follow the architecture.",
                                         "rationale": "The architecture is the approved contract."})]
        return self.done("Conflict resolved.")

    def k_other(self):
        return self.done(f"Handled {self.kind}.")

    k_info_request = k_other
    k_capacity_review = k_other


# ---------------------------------------------------------------- canned artefacts

REQUIREMENTS = """# Requirements
## Functional
- FR-1 Customers register and log in with email and password.
- FR-2 Admins create, update and deactivate products (SKU, name, price, stock).
- FR-3 Customers add products to a cart, change quantities and remove items.
- FR-4 Checkout charges the cart total through the payment gateway and creates an order.
- FR-5 Admin dashboard shows revenue, order count and low-stock products.
## Non-functional
- NFR-1 Passwords are stored with a salted slow hash. NFR-2 Money is integer cents.
## Acceptance criteria
- AC-1 Registration rejects duplicate emails. AC-2 Only admins manage products.
- AC-3 Cart quantities must be positive integers within stock. AC-4 A declined payment creates no order.
- AC-5 Checkout decrements stock atomically. AC-6 Dashboard totals match paid orders.
## Assumptions
Sandbox payment gateway; single currency."""

ARCHITECTURE = """# Architecture
Stack: Python 3.10 standard library (sqlite3). Layout: shop/db.py (schema), shop/store.py (services),
web/ (static frontend), tests/ (unit), tests/qa/ (acceptance).
API contract (served by shop.api in a later phase): POST /api/register, POST /api/login, GET /api/products,
POST /api/admin/products, POST /api/cart, GET /api/cart, POST /api/checkout, GET /api/admin/dashboard.
Security: PBKDF2 password hashing, random session tokens, admin role check on admin operations.
Payments behind a gateway interface with a sandbox implementation."""

DATA_MODEL_DOC = """# Data model
customers(id, email UNIQUE, password_hash, name, is_admin) · products(id, sku UNIQUE, name, price_cents ≥ 0,
stock ≥ 0, active) · cart_items(customer_id, product_id, quantity) PK(customer_id, product_id) ·
orders(id, customer_id, total_cents, status, payment_ref, created_at) · order_items(order_id, product_id,
quantity > 0, unit_price_cents). Money in integer cents; stock CHECK prevents negative inventory."""

DB_PY = '''import sqlite3

SCHEMA = """
CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, name TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0), stock INTEGER NOT NULL CHECK (stock >= 0),
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS cart_items (customer_id INTEGER NOT NULL REFERENCES customers(id),
  product_id INTEGER NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL,
  PRIMARY KEY (customer_id, product_id));
CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
  total_cents INTEGER NOT NULL, status TEXT NOT NULL, payment_ref TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS order_items (order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL);
"""


def connect(path=":memory:"):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA)
    return conn
'''

TEST_SCHEMA = '''import sqlite3

import pytest

from shop.db import connect


def test_schema_creates_tables():
    c = connect()
    names = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"customers", "products", "cart_items", "orders", "order_items"} <= names


def test_stock_cannot_go_negative():
    c = connect()
    with pytest.raises(sqlite3.IntegrityError):
        c.execute("INSERT INTO products (sku, name, price_cents, stock) VALUES ('X', 'x', 100, -1)")
'''

_STORE_HEAD = '''import hashlib
import hmac
import os
import secrets
from datetime import datetime, timezone

from shop.db import connect


class PaymentDeclined(Exception):
    pass


class SandboxGateway:
    """Test gateway: card 4000000000000002 is declined, any other card succeeds."""

    def charge(self, card, amount_cents):
        if card == "4000000000000002":
            raise PaymentDeclined("card declined")
        return "pay_" + secrets.token_hex(6)


def _hash(password, salt=None):
    salt = salt or os.urandom(16)
    return salt.hex() + ":" + hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 120_000).hex()


def _verify(password, stored):
    salt, digest = stored.split(":")
    return hmac.compare_digest(_hash(password, bytes.fromhex(salt)).split(":")[1], digest)


class Store:
    def __init__(self, path=":memory:", gateway=None):
        self.db = connect(path)
        self.gateway = gateway or SandboxGateway()
        self.sessions = {}

    def register(self, email, password, name, is_admin=False):
        if self.db.execute("SELECT 1 FROM customers WHERE email = ?", (email.lower(),)).fetchone():
            raise ValueError("email already registered")
        cur = self.db.execute("INSERT INTO customers (email, password_hash, name, is_admin) VALUES (?,?,?,?)",
                              (email.lower(), _hash(password), name, int(is_admin)))
        self.db.commit()
        return cur.lastrowid

    def login(self, email, password):
        row = self.db.execute("SELECT * FROM customers WHERE email = ?", (email.lower(),)).fetchone()
        if not row or not _verify(password, row["password_hash"]):
            raise PermissionError("invalid credentials")
        token = secrets.token_urlsafe(24)
        self.sessions[token] = row["id"]
        return token

    def _customer(self, token):
        if token not in self.sessions:
            raise PermissionError("not logged in")
        return self.db.execute("SELECT * FROM customers WHERE id = ?", (self.sessions[token],)).fetchone()

    def add_product(self, token, sku, name, price_cents, stock):
        if not self._customer(token)["is_admin"]:
            raise PermissionError("admin only")
        cur = self.db.execute("INSERT INTO products (sku, name, price_cents, stock) VALUES (?,?,?,?)",
                              (sku, name, int(price_cents), int(stock)))
        self.db.commit()
        return cur.lastrowid

    def products(self):
        return [dict(r) for r in self.db.execute("SELECT * FROM products WHERE active = 1 ORDER BY name")]
'''

_ADD_BUGGY = '''
    def add_to_cart(self, token, product_id, quantity):
        customer = self._customer(token)
        self.db.execute("INSERT INTO cart_items (customer_id, product_id, quantity) VALUES (?,?,?) "
                        "ON CONFLICT(customer_id, product_id) DO UPDATE SET quantity = excluded.quantity",
                        (customer["id"], product_id, quantity))
        self.db.commit()
'''

_ADD_FIXED = '''
    def add_to_cart(self, token, product_id, quantity):
        customer = self._customer(token)
        if not isinstance(quantity, int) or quantity <= 0:
            raise ValueError("quantity must be a positive integer")
        product = self.db.execute("SELECT stock FROM products WHERE id = ? AND active = 1", (product_id,)).fetchone()
        if not product:
            raise ValueError("unknown product")
        if quantity > product["stock"]:
            raise ValueError("not enough stock")
        self.db.execute("INSERT INTO cart_items (customer_id, product_id, quantity) VALUES (?,?,?) "
                        "ON CONFLICT(customer_id, product_id) DO UPDATE SET quantity = excluded.quantity",
                        (customer["id"], product_id, quantity))
        self.db.commit()
'''

_STORE_TAIL = '''
    def cart(self, token):
        customer = self._customer(token)
        rows = self.db.execute("SELECT p.id, p.name, p.price_cents, c.quantity FROM cart_items c JOIN products p "
                               "ON p.id = c.product_id WHERE c.customer_id = ?", (customer["id"],)).fetchall()
        items = [dict(r) for r in rows]
        return {"items": items, "total_cents": sum(i["price_cents"] * i["quantity"] for i in items)}

    def checkout(self, token, card):
        customer = self._customer(token)
        cart = self.cart(token)
        if not cart["items"]:
            raise ValueError("cart is empty")
        ref = self.gateway.charge(card, cart["total_cents"])
        with self.db:
            for i in cart["items"]:
                updated = self.db.execute("UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?",
                                          (i["quantity"], i["id"], i["quantity"])).rowcount
                if not updated:
                    raise ValueError("not enough stock for " + i["name"])
            cur = self.db.execute("INSERT INTO orders (customer_id, total_cents, status, payment_ref, created_at) "
                                  "VALUES (?,?,?,?,?)", (customer["id"], cart["total_cents"], "paid", ref,
                                                         datetime.now(timezone.utc).isoformat()))
            for i in cart["items"]:
                self.db.execute("INSERT INTO order_items VALUES (?,?,?,?)",
                                (cur.lastrowid, i["id"], i["quantity"], i["price_cents"]))
            self.db.execute("DELETE FROM cart_items WHERE customer_id = ?", (customer["id"],))
        return cur.lastrowid

    def dashboard(self, token):
        if not self._customer(token)["is_admin"]:
            raise PermissionError("admin only")
        revenue, count = self.db.execute("SELECT COALESCE(SUM(total_cents),0), COUNT(*) FROM orders "
                                         "WHERE status = 'paid'").fetchone()
        low = [dict(r) for r in self.db.execute("SELECT sku, name, stock FROM products WHERE stock < 5")]
        return {"revenue_cents": revenue, "orders": count, "low_stock": low}
'''

STORE_PY_BUGGY = _STORE_HEAD + _ADD_BUGGY + _STORE_TAIL
STORE_PY_FIXED = _STORE_HEAD + _ADD_FIXED + _STORE_TAIL

TEST_STORE = '''import pytest

from shop.store import PaymentDeclined, Store


@pytest.fixture
def shop():
    s = Store()
    s.register("admin@shop.test", "pw-admin", "Admin", is_admin=True)
    s.register("ana@shop.test", "pw-ana", "Ana")
    admin = s.login("admin@shop.test", "pw-admin")
    pid = s.add_product(admin, "TEE-1", "T-shirt", 1999, 10)
    return s, admin, s.login("ana@shop.test", "pw-ana"), pid


def test_duplicate_email_rejected(shop):
    s, *_ = shop
    with pytest.raises(ValueError):
        s.register("ANA@shop.test", "x", "Ana again")


def test_checkout_creates_order_and_decrements_stock(shop):
    s, admin, ana, pid = shop
    s.add_to_cart(ana, pid, 2)
    assert s.cart(ana)["total_cents"] == 3998
    s.checkout(ana, "4242424242424242")
    assert s.products()[0]["stock"] == 8
    assert s.dashboard(admin)["revenue_cents"] == 3998


def test_declined_payment_creates_no_order(shop):
    s, admin, ana, pid = shop
    s.add_to_cart(ana, pid, 1)
    with pytest.raises(PaymentDeclined):
        s.checkout(ana, "4000000000000002")
    assert s.dashboard(admin)["orders"] == 0
'''

TEST_QA = '''import pytest

from shop.store import Store


@pytest.fixture
def shop():
    s = Store()
    s.register("admin@shop.test", "pw", "Admin", is_admin=True)
    s.register("bob@shop.test", "pw", "Bob")
    admin = s.login("admin@shop.test", "pw")
    return s, admin, s.login("bob@shop.test", "pw"), s.add_product(admin, "MUG", "Mug", 900, 3)


def test_ac2_only_admins_manage_products(shop):
    s, admin, bob, pid = shop
    with pytest.raises(PermissionError):
        s.add_product(bob, "HACK", "Free stuff", 0, 99)


@pytest.mark.parametrize("qty", [0, -3])
def test_ac3_cart_quantity_must_be_positive(shop, qty):
    s, admin, bob, pid = shop
    with pytest.raises(ValueError):
        s.add_to_cart(bob, pid, qty)
    assert s.cart(bob)["items"] == []


def test_ac3_cannot_exceed_stock(shop):
    s, admin, bob, pid = shop
    with pytest.raises(ValueError):
        s.add_to_cart(bob, pid, 4)


def test_empty_cart_cannot_check_out(shop):
    s, admin, bob, pid = shop
    with pytest.raises(ValueError):
        s.checkout(bob, "4242424242424242")
'''

TEST_PLAN = """# Test plan
AC-1 duplicate email → tests/test_store.py::test_duplicate_email_rejected
AC-2 admin-only products → tests/qa::test_ac2_only_admins_manage_products
AC-3 positive quantities within stock → tests/qa::test_ac3_*
AC-4 declined payment → tests/test_store.py::test_declined_payment_creates_no_order
AC-5/AC-6 stock and dashboard → tests/test_store.py::test_checkout_creates_order_and_decrements_stock"""

INDEX_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Shop</title></head>
<body><header><h1>Shop</h1><nav><a href="#products">Products</a> <a href="#cart">Cart</a>
<a href="#admin">Admin</a></nav></header><main id="view"></main><script type="module" src="app.js"></script></body></html>
"""

APP_JS_FIRST = """const view = document.getElementById('view');
async function api(path, opts = {}) { const r = await fetch('/api' + path, opts); return r.json(); }
async function products() {
  const items = await api('/products');
  view.innerHTML = items.map(p => `<article><h2>${p.name}</h2><p>${(p.price_cents / 100).toFixed(2)}</p></article>`).join('');
}
window.addEventListener('hashchange', products); products();
"""

APP_JS = """const view = document.getElementById('view');
async function api(path, opts = {}) { const r = await fetch('/api' + path, opts); return r.json(); }
function card(p) {
  const el = document.createElement('article');
  const h = document.createElement('h2'); h.textContent = p.name;
  const price = document.createElement('p'); price.textContent = (p.price_cents / 100).toFixed(2);
  el.append(h, price); return el;
}
async function products() { view.replaceChildren(...(await api('/products')).map(card)); }
window.addEventListener('hashchange', products); products();
"""
