import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

export const countNotes = onDocumentCreated('notes/{id}', async (event) => {
  const owner = event.data?.get('ownerId');
  if (!owner) return;
  const db = getFirestore();
  const count = (await db.collection('notes').where('ownerId', '==', owner).count().get()).data().count;
  await db.doc(`users/${owner}`).update({ noteCount: count });
});

// Keep a sharedAt timestamp on every shared note.
export const stampShared = onDocumentWritten('notes/{id}', async (event) => {
  const after = event.data?.after;
  if (!after?.get('shareToken')) return;
  await after.ref.update({ sharedAt: Date.now() });
});
