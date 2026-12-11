import { TableSkeleton } from "@/components/skeleton";

export default function TasksLoading() {
  return (
    <>
      <TableSkeleton rows={8} />
    </>
  );
}
