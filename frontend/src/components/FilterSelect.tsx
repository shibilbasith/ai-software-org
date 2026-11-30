import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const ALL = "__all";

/** A compact select with an "All" option; `value` "" means no filter. */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
  className,
  allLabel = "All",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
  allLabel?: string;
}) {
  return (
    <label className={cn("flex items-center gap-1.5 text-[12px] text-muted-foreground", className)}>
      <span className="shrink-0">{label}</span>
      <Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
        <SelectTrigger size="sm" className="min-w-28 bg-background text-[12.5px] text-foreground">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={ALL}>{allLabel}</SelectItem>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
