// Express 4 does not catch errors thrown (or promises rejected) inside async
// route handlers. The request then never gets an answer: it hangs until the
// platform times it out (300s on Vercel) or the process crashes.
// This patches Express so those errors go to the normal error handler instead.
// Must be imported before any router is used.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Layer = require("express/lib/router/layer");

const original = Layer.prototype.handle_request;

Layer.prototype.handle_request = function (req: unknown, res: unknown, next: (err?: unknown) => void) {
  const fn = this.handle;
  // Error handlers (4 arguments) are left to Express's own logic.
  if (typeof fn !== "function" || fn.length > 3) return original.call(this, req, res, next);
  try {
    const result = fn(req, res, next);
    if (result && typeof result.catch === "function") result.catch(next);
  } catch (err) {
    next(err);
  }
};

export {};
