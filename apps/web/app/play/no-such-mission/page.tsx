import { notFound } from "next/navigation";

/**
 * Where the proxy sends /play/<id> for an id that names no workshop. It is a static route,
 * so the build renders its 404 once, before any request: every stray id gets that page and
 * its 404 status, and none renders or caches a page of its own.
 */
export default function NoSuchMission(): never {
  notFound();
}
