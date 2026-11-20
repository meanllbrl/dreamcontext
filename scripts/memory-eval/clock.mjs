// Clock preload for measured processes (`NODE_OPTIONS=--import <this>`): time starts at
// MEMORY_EVAL_AT and keeps moving, so a case replayed on any day ranks as it did at its turn.
// An offset, never a frozen value (`takeSessionStartPart` waits on Date.now()). Child node
// processes inherit NODE_OPTIONS and MEMORY_EVAL_AT, so they see the same clock.
const at = Date.parse(process.env.MEMORY_EVAL_AT ?? '');
if (Number.isFinite(at)) {
  const RealDate = Date;
  const realNow = RealDate.now.bind(RealDate);
  const offset = at - realNow();
  function EvalDate(...args) {
    if (!new.target) return new RealDate(realNow() + offset).toString();
    return args.length === 0 ? new RealDate(realNow() + offset) : new RealDate(...args);
  }
  EvalDate.prototype = RealDate.prototype;
  EvalDate.now = () => realNow() + offset;
  EvalDate.parse = RealDate.parse;
  EvalDate.UTC = RealDate.UTC;
  globalThis.Date = EvalDate;
}
