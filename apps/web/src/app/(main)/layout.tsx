import { requireSession } from "@/lib/auth.server";
import { Shell } from "@/components/shell";

export default async function MainLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  return <Shell username={session.sub}>{children}</Shell>;
}
