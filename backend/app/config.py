"""Runtime configuration, read from environment variables or backend/.env."""

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    anthropic_api_key: str = ""
    claude_model: str = "claude-opus-5-5"

    # "claude" calls the Anthropic API. "scripted" swaps in a deterministic,
    # rule-based stand-in so the orchestration can be exercised without a key.
    # The dashboard shows which one is active.
    llm_mode: str = "claude"

    data_dir: Path = BACKEND_DIR / "data"

    # Orchestration limits
    max_parallel_runs: int = 4          # agent runs executing at the same time
    max_turns_per_run: int = 30         # model round-trips per task attempt
    max_task_attempts: int = 3          # retries after a failed run before escalation
    max_review_cycles: int = 3          # code-review rejections before escalation
    max_qa_cycles: int = 3              # QA defect rounds before escalation
    max_info_requests_per_project: int = 20
    max_blocker_resolutions: int = 2      # per task, before it goes to the human
    max_tasks_per_project: int = 250      # backstop against runaway task creation
    default_budget_usd: float = 75.0
    scheduler_interval_s: float = 1.0

    # Price per million tokens for cost tracking (Claude Opus 5.5 list price).
    price_input_per_mtok: float = 4.0
    price_output_per_mtok: float = 20.0
    price_cache_read_per_mtok: float = 0.20
    price_cache_write_per_mtok: float = 5.0

    command_timeout_s: int = 120
    # Scripted mode only: seconds each scripted "model call" takes, so the demo
    # visibly works at human speed (0 in tests).
    scripted_delay_s: float = 0.0
    # Where agents' commands run. "auto": the Docker sandbox if its image exists, else locally.
    command_sandbox: str = "auto"         # auto | docker | local
    sandbox_image: str = "ai-org-sandbox:latest"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "org.db"

    @property
    def workspaces_dir(self) -> Path:
        return self.data_dir / "workspaces"

    @property
    def deployments_dir(self) -> Path:
        return self.data_dir / "deployments"

    @property
    def releases_dir(self) -> Path:
        return self.data_dir / "releases"


settings = Settings()
