import { createNextRouteHandlers } from "@taiinet/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const { GET, POST, PUT, OPTIONS } = createNextRouteHandlers();
