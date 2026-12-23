/**
 * The Telegram adapter of the room runner (tg-grup C3; slack-izin-profili C1). The runner itself
 * is carrier-free (`src/server/rooms/runner.ts`); this file wires it to the Telegram hub: group
 * messages, the Onayla/Reddet card, the access and draft cards, and "Kendim yazayım".
 */
import { RoomRunner, type RoomDeps } from '../rooms/runner.js';
import type { TelegramHub } from './hub.js';
import { setRoomRequestProbe } from '../../lib/super/inbox.js';

export {
  RoomRunner, roomAgentArgs, roomRecallBlock, parseRoomOutput, readRoomFiles, picturesOfSay, splitEscaped,
  ROOM_MODEL, ROOM_EFFORT, ROOM_TIMEOUT_MS, ROOM_RECALL_DEADLINE_MS, ROOM_FILES_MAX_BYTES, tgPerson,
  type RoomDeps, type RoomSayResult, type RoomFileRules,
} from '../rooms/runner.js';

export function wireTelegramRooms(hub: TelegramHub, deps: RoomDeps = {}): RoomRunner {
  const runner = new RoomRunner(hub, deps);
  hub.rooms = runner;
  setRoomRequestProbe((root, superId, request) => runner.requestState(root, superId, request));
  hub.captureHook = (ab, msg) => runner.onCapture(ab, msg);
  return runner;
}
