/**
 * An Antigravity conversation read in the Claude transcript shape. Moved to the Gemini adapter
 * (plan gemini-esitlik W1 Lane B, `agent-runtime/adapters/gemini/history.ts`); this file keeps the
 * old names for their importers until W4 removes it.
 */
export {
  antigravityTranscriptsDir,
  conversationToClaudeJsonl,
  ownerWords,
  protoFields,
  writeGeminiTranscript as writeAntigravityTranscript,
  type ConversationRow,
} from './agent-runtime/adapters/gemini/history.js';
