import { Link } from "react-router";
import { EmptyState } from "@/components/common";

export default function NotFound() {
  return (
    <EmptyState
      title="No such page"
      hint={
        <Link to="/" className="text-primary underline">
          Back to overview
        </Link>
      }
    />
  );
}
