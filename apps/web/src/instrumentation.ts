export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerScheduler } = await import("./instrumentation-node");
    await registerScheduler();
  }
}
