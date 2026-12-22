import { handle } from "./app.js";
Deno.serve((req: Request) => handle(req, Deno.env.toObject()));
