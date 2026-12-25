import { redirect } from "next/navigation";

/** Entry point: the app shell decides between login, onboarding, workspace selection and dashboard. */
export default function Home() {
  redirect("/dashboard");
}
