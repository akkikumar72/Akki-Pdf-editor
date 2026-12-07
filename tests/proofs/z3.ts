// Shared Z3 setup for the machine-checked proofs in this folder.
import { init, killThreads, type Context } from "z3-solver";

type Api = Awaited<ReturnType<typeof init>>;
let api: Api | undefined;
let context: Context<"main"> | undefined;

export async function z3() {
  api ??= await init();
  context ??= api.Context("main");
  return context;
}

/** Z3 runs on worker threads; stop them so the test worker can exit. */
export async function shutdownZ3() {
  if (api) await killThreads(api.em);
}

export type Z3 = Awaited<ReturnType<typeof z3>>;
type Bool = ReturnType<Z3["Bool"]["const"]>;

/**
 * Checks `assumptions ⇒ claim` for every value of the free variables by asking
 * Z3 for a model of `assumptions ∧ ¬claim`. "unsat" means no counterexample
 * exists: the claim is proved. Otherwise the model is the counterexample.
 */
export async function check(Z3: Z3, assumptions: Bool[], claim: Bool) {
  const solver = new Z3.Solver();
  for (const assumption of assumptions) solver.add(assumption);
  solver.add(Z3.Not(claim));
  const result = await solver.check();
  return { result, model: result === "sat" ? solver.model() : undefined };
}
