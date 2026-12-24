import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export default async function HomePage() {
  const cookieStore = await cookies();
  const hasSession = cookieStore.has("linkara_token") || cookieStore.has("linkara_refresh");
  redirect(hasSession ? "/dashboard" : "/login");
}
