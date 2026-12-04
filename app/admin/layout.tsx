import { hasAdminRole, requirePageUser } from "@/src/server/auth";
import { notFound, redirect } from "next/navigation";

export default async function AdminLayout({ children }: React.PropsWithChildren) {
  const user = await requirePageUser();
  if (!user) redirect("/login?redirect=%2Fadmin");
  if (!(await hasAdminRole(user.sub))) notFound();

  return children;
}
