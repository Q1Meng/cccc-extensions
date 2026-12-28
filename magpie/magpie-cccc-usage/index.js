import { runCollector } from "./collector.js";

// Magpie treats every exported function in this module as a plugin entry point.
export const CcccGroupUsage = async () => {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runCollector([], (error) => {
      running = false;
      if (error) console.warn("[magpie-cccc-usage] 统计更新失败，保留上次快照");
    });
  };
  setTimeout(tick, 3500).unref?.();
  setInterval(tick, 60_000).unref?.();
  return {};
};
