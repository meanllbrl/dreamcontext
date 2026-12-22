import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

export const countNotes = onDocumentCreated('notes/{id}', async (event) => {
  const owner = event.data?.get('ownerId');
  if (!owner) return;
  const db = getFirestore();
  const count = (await db.collection('notes').where('ownerId', '==', owner).count().get()).data().count;
  await db.doc(`users/${owner}`).update({ noteCount: count });
});
