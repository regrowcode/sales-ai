import { getHomeContent } from "@/lib/home";

export default function Home() {
  const { title, body } = getHomeContent();
  return (
    <main>
      <h1>{title}</h1>
      <p>{body}</p>
    </main>
  );
}
