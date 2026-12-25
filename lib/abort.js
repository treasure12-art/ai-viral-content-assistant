// 请求取消工具（V2.1.1 竞态修复）：把客户端断开信号（req.signal）与超时信号合并，
// 任一触发即取消上游 fetch（Keenable/AI/Deepgram），避免旧请求继续消耗额度并回写过期结果。
// 手写合并而不用 AbortSignal.any，兼容 Node 18。
export function combineSignals(signals, timeoutMs) {
  const controller = new AbortController();
  const cleanups = [];
  const abort = (reason) => { if (!controller.signal.aborted) controller.abort(reason); };
  for (const s of signals || []) {
    if (!s) continue;
    if (s.aborted) { abort(s.reason); break; }
    const onAbort = () => abort(s.reason);
    s.addEventListener("abort", onAbort, { once: true });
    cleanups.push(() => s.removeEventListener("abort", onAbort));
  }
  let timer = null;
  if (timeoutMs && timeoutMs > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      const e = new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
      e.name = "TimeoutError";
      abort(e);
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
  }
  return {
    signal: controller.signal,
    // fetch 完成后调用，解除监听与定时器，避免泄漏
    cleanup() {
      if (timer) clearTimeout(timer);
      cleanups.forEach((fn) => fn());
    },
  };
}

export function isAbortError(e) {
  return e?.name === "AbortError" || e?.code === "ABORT_ERR" || e?.cause?.name === "AbortError";
}
