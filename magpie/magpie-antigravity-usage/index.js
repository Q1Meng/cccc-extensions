import { refresh } from "./usage.js";

// A read-only page plugin. Never registers auth, gateway, providers, models or inference hooks.
export const SubscriptionView = async () => {
  const tick = () => {
    void refresh(false).catch(() => {});
  };
  setTimeout(tick, 4000).unref?.();
  setInterval(tick, 60_000).unref?.();
  return {};
};
