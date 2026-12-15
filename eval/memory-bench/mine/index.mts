// `bench mine <set>`: builds one case file under cases/. Read-only on the brains (git log/show, file reads).
export async function mine(set: string, o: { force: boolean }): Promise<void> {
  switch (set) {
    case 'real': return (await import('./real.mts')).mineReal(o.force);
    case 'zero-tool': return (await import('./zero-tool.mts')).mineZeroTool(o.force);
    case 'history': return (await import('./history.mts')).mineHistory();
    case 'negative': return (await import('./negative.mts')).mineNegative(o.force);
    case 'lineage': return (await import('./negative.mts')).mineLineage(o.force);
    case 'lineage-text': return (await import('./negative.mts')).mineLineageText(o.force);
    case 'learnables': return (await import('./learnables.mts')).mineLearnables(o.force);
    case 'seeded': return (await import('./seeded.mts')).mineSeeded(o.force);
    default: throw new Error('sets: real | zero-tool | history | negative | lineage | lineage-text | learnables | seeded');
  }
}
