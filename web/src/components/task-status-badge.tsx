import { Badge } from "@/components/ui/badge";
import { taskStatusLabel, taskStatusVariant } from "@/lib/task-format";

export function TaskStatusBadge({ status }: { status: string }) {
  return <Badge variant={taskStatusVariant(status)}>{taskStatusLabel(status)}</Badge>;
}
