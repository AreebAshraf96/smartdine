export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.WHATSAPP_ACCESS_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) return;
  const { drainOrderAlerts } = await import("./lib/orderAlerts");
  const poll = async () => {
    try {
      await drainOrderAlerts();
    } catch {
      console.error("Unable to check WhatsApp alerts. Check migration 019 and Supabase connectivity.");
    } finally {
      setTimeout(poll, 15_000).unref();
    }
  };
  void poll();
}
