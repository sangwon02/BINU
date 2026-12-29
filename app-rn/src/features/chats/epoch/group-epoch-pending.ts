export interface PendingGroupEpochDelivery {
  roomId: string;
  receiptId: string;
  envelopeBase64: string;
}

const pending = new Map<string, PendingGroupEpochDelivery>();
let replay: ((entry: PendingGroupEpochDelivery) => Promise<void>) | null = null;

export function enqueueGroupEpochDelivery(entry: PendingGroupEpochDelivery): void {
  if (pending.size >= 512 && !pending.has(entry.receiptId)) {
    const oldest = pending.keys().next().value as string | undefined;
    if (oldest !== undefined) pending.delete(oldest);
  }
  pending.set(entry.receiptId, entry);
}

export function registerGroupEpochReplay(
  handler: (entry: PendingGroupEpochDelivery) => Promise<void>,
): () => void {
  replay = handler;
  return () => {
    if (replay === handler) replay = null;
  };
}

export async function retryPendingGroupEpoch(roomId: string): Promise<void> {
  const handler = replay;
  if (handler === null) return;
  for (const [receiptId, entry] of [...pending]) {
    if (entry.roomId !== roomId) continue;
    pending.delete(receiptId);
    await handler(entry);
  }
}

export function clearPendingGroupEpoch(): void {
  pending.clear();
}
