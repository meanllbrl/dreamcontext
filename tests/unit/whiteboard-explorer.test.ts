import { describe, it, expect } from 'vitest';
import {
  GROUP_MAX, addEmptyGroup, buildExplorer, emptyExplorerPrefs, groupLength, groupSpelling, keepGroupIfEmptied,
  pruneExplorerPrefs, realGroupNames, renameGroupInPrefs, sanitizeExplorerPrefs, toggleCollapsed, togglePin,
  touchRecent, validGroupName, RECENT_MAX, moveGroup, stepGroup, composeOrder, expandFolder, movedFolderPath, removeEmptyGroup,
  canMoveFolder, emptiedFolder, folderPrefixes,
} from '../../dashboard/src/pages/whiteboards/explorerLogic';
import { fold } from '../../dashboard/src/pages/whiteboards/boardSwitcherLogic';
import * as server from '../../src/lib/whiteboards/validate.js';

/** A folder path over GROUP_PATH_MAX (240 code points): depth is free, only the whole path is bounded. */
const TOO_LONG = `${'abcdefghij/'.repeat(25)}z`;

/** The board explorer's pure half (dashboard/src/pages/whiteboards/explorerLogic.ts). */

const b = (slug: string, group?: string, name = slug) => ({ slug, name, description: '', ...(group ? { group } : {}) });

describe('mirrors of the server rules', () => {
  it('GROUP_MAX, the code-point length, the fold and the name check agree with src/lib/whiteboards/validate.ts', () => {
    expect(GROUP_MAX).toBe(server.GROUP_MAX);
    for (const s of ['Satış', 'SATIS', 'Tilki metrics', 'İş', 'ğğ😀', 'Ünite']) {
      expect(fold(s)).toBe(server.foldGroup(s));
      expect(groupLength(s)).toBe(server.groupLength(s));
    }
    for (const s of ['ok', ' padded ', 'a/b', '', 'x'.repeat(61), '😀'.repeat(60), 'line\nbreak']) {
      expect(validGroupName(s)).toBe(server.readGroup(s));
    }
  });
});

describe('prefs', () => {
  it('sanitize keeps only the shape; nothing is pruned on read', () => {
    expect(sanitizeExplorerPrefs(null)).toEqual(emptyExplorerPrefs());
    const p = sanitizeExplorerPrefs({ open: 'yes', pinned: ['a', 'a', 3, 'gone'], recent: ['1', '2', '3', '4', '5', '6'], emptyGroups: ['ok', TOO_LONG], collapsed: ['x'] });
    expect(p).toEqual({ open: null, pinned: ['a', 'gone'], recent: ['1', '2', '3', '4', '5'], emptyGroups: ['ok'], collapsed: ['x'] });
  });

  it('recent keeps the newest first, at most RECENT_MAX', () => {
    let p = emptyExplorerPrefs();
    for (const s of ['a', 'b', 'c', 'd', 'e', 'f', 'b']) p = touchRecent(p, s);
    expect(p.recent).toEqual(['b', 'f', 'e', 'd', 'c']);
    expect(p.recent.length).toBe(RECENT_MAX);
    expect(touchRecent(p, 'b')).toBe(p);
  });

  it('prune drops deleted boards and empty groups a board now carries — and returns the same object when nothing changed', () => {
    const p = { ...emptyExplorerPrefs(), pinned: ['a', 'gone'], recent: ['gone', 'a'], emptyGroups: ['Tilki', 'Fresh'] };
    const boards = [b('a', 'tilki')];
    const next = pruneExplorerPrefs(p, boards);
    expect(next).toMatchObject({ pinned: ['a'], recent: ['a'], emptyGroups: ['Fresh'] });
    expect(pruneExplorerPrefs(next, boards)).toBe(next);
  });

  it('pin, collapse (by fold) and empty groups', () => {
    let p = togglePin(emptyExplorerPrefs(), 'a');
    expect(p.pinned).toEqual(['a']);
    p = togglePin(p, 'a');
    expect(p.pinned).toEqual([]);
    p = toggleCollapsed(p, 'Satış');
    expect(p.collapsed).toEqual([fold('Satış')]);
    p = addEmptyGroup(p, 'New', ['Old']);
    expect(addEmptyGroup(p, 'new', ['Old'])).toBe(p);
    expect(addEmptyGroup(p, 'OLD', ['Old'])).toBe(p);
  });

  it('a group rename carries its collapsed and empty entries; ungroup drops them', () => {
    const p = { ...emptyExplorerPrefs(), collapsed: [fold('Satis')], emptyGroups: ['Satis'] };
    const r = renameGroupInPrefs(p, 'Satis', 'Satış');
    expect(r.emptyGroups).toEqual(['Satış']);
    expect(r.collapsed).toEqual([fold('Satış')]);
    expect(renameGroupInPrefs(p, 'satis', null)).toMatchObject({ collapsed: [], emptyGroups: [] });
  });

  it('moving or deleting the last board of a group keeps it as an empty group', () => {
    const boards = [b('a', 'Solo'), b('x', 'Pair'), b('y', 'Pair')];
    expect(keepGroupIfEmptied(emptyExplorerPrefs(), boards, 'a').emptyGroups).toEqual(['Solo']);
    expect(keepGroupIfEmptied(emptyExplorerPrefs(), boards, 'x').emptyGroups).toEqual([]);
    expect(keepGroupIfEmptied(emptyExplorerPrefs(), [b('n')], 'n').emptyGroups).toEqual([]);
  });
});

describe('buildExplorer', () => {
  const boards = [
    b('revenue', 'Tilki metrics', 'REVENUE'),
    b('crm', 'tilki metrics', 'CRM'),
    b('acq', 'Tilki metrics', 'ACQUISITION'),
    b('onb', 'Product screens', 'Onboarding'),
    b('control-panel', undefined, 'Control Panel'),
    b('test', undefined, 'Test'),
    { ...b('proto', '__proto__', 'Proto') },
  ];

  it('groups by fold with the majority spelling, sorted, boards by name; ungrouped last', () => {
    const v = buildExplorer(boards, emptyExplorerPrefs(), '', null);
    expect(v.groups.map((g) => [g.name, g.boards.map((x) => x.name)])).toEqual([
      ['__proto__', ['Proto']],
      ['Product screens', ['Onboarding']],
      ['Tilki metrics', ['ACQUISITION', 'CRM', 'REVENUE']],
    ]);
    expect(v.ungrouped.map((x) => x.slug)).toEqual(['control-panel', 'test']);
    expect(groupSpelling(['tilki', 'Tilki', 'Tilki'])).toBe('Tilki');
    expect(groupSpelling(['b', 'a'])).toBe('a');
    expect(realGroupNames(boards)).toEqual(['__proto__', 'Product screens', 'Tilki metrics']);
  });

  it('collapse follows the prefs, the open board\'s group included (a click on it must fold it)', () => {
    const prefs = toggleCollapsed(emptyExplorerPrefs(), 'Product screens');
    const v = buildExplorer(boards, prefs, '', 'onb');
    expect(v.groups.find((g) => g.name === 'Product screens')!.collapsed).toBe(true);
    expect(v.groups.find((g) => g.name === 'Tilki metrics')!.collapsed).toBe(false);
  });

  it('pinned and recent: recent leaves out the open board and shows at most 3', () => {
    const prefs = { ...emptyExplorerPrefs(), pinned: ['control-panel', 'gone'], recent: ['onb', 'crm', 'test', 'acq', 'revenue'] };
    const v = buildExplorer(boards, prefs, '', 'onb');
    expect(v.pinned.map((x) => x.slug)).toEqual(['control-panel']);
    expect(v.recent.map((x) => x.slug)).toEqual(['crm', 'test', 'acq']);
  });

  it('search matches name, slug and group by fold; groups open, pinned/recent/empty hide', () => {
    const prefs = { ...toggleCollapsed(emptyExplorerPrefs(), 'Tilki metrics'), pinned: ['test'], emptyGroups: ['Later'] };
    const v = buildExplorer(boards, prefs, 'TILKI rev', null);
    expect(v.searching).toBe(true);
    expect(v.hits.map((x) => x.slug)).toEqual(['revenue']);
    expect(v.groups[0].collapsed).toBe(false);
    expect(v.pinned).toEqual([]);
    expect(v.groups.some((g) => g.empty)).toBe(false);
    expect(buildExplorer(boards, prefs, 'nothing-like-this', null).hits).toEqual([]);
  });

  it('an empty group shows unless a real group folds the same way', () => {
    const prefs = { ...emptyExplorerPrefs(), emptyGroups: ['Later', 'PRODUCT SCREENS'] };
    const v = buildExplorer(boards, prefs, '', null);
    expect(v.groups.filter((g) => g.empty).map((g) => g.name)).toEqual(['Later']);
  });
});

describe('the group PATCH body', () => {
  it('always sends expectGroup, null for an ungrouped board (undefined would skip the check)', async () => {
    const { groupPatchBody } = await import('../../dashboard/src/hooks/useWhiteboards');
    expect(JSON.parse(JSON.stringify(groupPatchBody('G', undefined)))).toEqual({ group: 'G', expectGroup: null });
    expect(groupPatchBody(null, 'Old')).toEqual({ group: null, expectGroup: 'Old' });
  });
});

describe('group order (drag a group header, or Move up / Move down)', () => {
  const boards = [b('1', 'Alpha'), b('2', 'beta'), b('3', 'Gamma'), b('4')];
  const names = (order: string[]) => buildExplorer(boards, emptyExplorerPrefs(), '', null, order).groups.map((g) => g.name);

  it('listed groups come first in the stored order (by fold), the rest by name', () => {
    expect(names([])).toEqual(['Alpha', 'beta', 'Gamma']);
    expect(names(['GAMMA', 'Beta'])).toEqual(['Gamma', 'beta', 'Alpha']);
    expect(names(['gone', 'alpha'])).toEqual(['Alpha', 'beta', 'Gamma']);
    // Pinned, Recent and Ungrouped are not groups and never move.
    expect(buildExplorer(boards, emptyExplorerPrefs(), '', null, ['Gamma']).ungrouped.map((x) => x.slug)).toEqual(['4']);
  });

  it('an empty group (prefs only) takes its stored place too', () => {
    const prefs = { ...emptyExplorerPrefs(), emptyGroups: ['Zed'] };
    expect(buildExplorer(boards, prefs, '', null, ['Zed']).groups.map((g) => g.name)).toEqual(['Zed', 'Alpha', 'beta', 'Gamma']);
  });

  it('moveGroup places before or after the target and returns every name; a no-op is null', () => {
    const shown = buildExplorer(boards, emptyExplorerPrefs(), '', null, []).groups;
    expect(moveGroup(shown, 'gamma', 'alpha', false)).toEqual(['Gamma', 'Alpha', 'beta']);
    expect(moveGroup(shown, 'alpha', 'gamma', true)).toEqual(['beta', 'Gamma', 'Alpha']);
    expect(moveGroup(shown, 'alpha', 'beta', false)).toBeNull();
    expect(moveGroup(shown, 'alpha', 'alpha', true)).toBeNull();
    expect(moveGroup(shown, 'nope', 'alpha', true)).toBeNull();
  });

  it('stepGroup moves one place and stops at the ends', () => {
    const shown = buildExplorer(boards, emptyExplorerPrefs(), '', null, []).groups;
    expect(stepGroup(shown, 'beta', -1)).toEqual(['beta', 'Alpha', 'Gamma']);
    expect(stepGroup(shown, 'beta', 1)).toEqual(['Alpha', 'Gamma', 'beta']);
    expect(stepGroup(shown, 'alpha', -1)).toBeNull();
    expect(stepGroup(shown, 'gamma', 1)).toBeNull();
  });
});

describe('folders, two levels deep', () => {
  const tree = [
    b('k', 'Pazarlama', 'Kampanya'), b('m', 'Pazarlama/Reklamlar', 'Meta'), b('t', 'pazarlama/reklamlar', 'TikTok'),
    b('q', 'Pazarlama/Funnel', 'Quiz'), b('y', 'Ürün', 'Yol'), b('o', 'Ops/Kur', 'Kurulum'), b('l'),
  ];

  it('the server and the dashboard agree on a folder path', () => {
    for (const s of ['A/B', ' A / B ', 'a/b/c', TOO_LONG, '/b', 'a/', 'a／b', 'Pazarlama/Reklamlar']) {
      expect(validGroupName(s)).toBe(server.readGroup(s));
    }
  });

  it('builds the tree: sub-folders under their folder, counts include sub-folders, spelling by vote', () => {
    const v = buildExplorer(tree, emptyExplorerPrefs(), '', null);
    const pz = v.groups.find((g) => g.key === 'pazarlama')!;
    expect(pz.total).toBe(4);
    expect(pz.boards.map((x) => x.slug)).toEqual(['k']);
    expect(pz.subs.map((x) => [x.label, x.name, x.parent, x.total])).toEqual([
      ['Funnel', 'Pazarlama/Funnel', 'pazarlama', 1], ['Reklamlar', 'Pazarlama/Reklamlar', 'pazarlama', 2],
    ]);
    // A folder that holds only a sub-folder is still a folder, and not empty.
    const ops = v.groups.find((g) => g.key === 'ops')!;
    expect([ops.boards.length, ops.subs.length, ops.empty]).toEqual([0, 1, false]);
    expect(v.ungrouped.map((x) => x.slug)).toEqual(['l']);
    // Screen order: a folder's sub-folders, then its own boards.
    expect(v.hits.slice(0, 5).map((x) => x.slug)).toEqual(['o', 'q', 'm', 't', 'k']);
  });

  it('a collapsed sub-folder hides its boards; an empty sub-folder lives in prefs under its folder', () => {
    let p = toggleCollapsed(emptyExplorerPrefs(), 'Pazarlama/Reklamlar');
    p = addEmptyGroup(p, 'Ürün/Ekranlar', realGroupNames(tree));
    p = addEmptyGroup(p, 'Yeni/Alt', realGroupNames(tree));
    const v = buildExplorer(tree, p, '', null);
    expect(v.hits.map((x) => x.slug)).not.toContain('m');
    const urun = v.groups.find((g) => g.key === 'urun')!;
    expect(urun.subs.map((x) => [x.label, x.empty])).toEqual([['Ekranlar', true]]);
    const yeni = v.groups.find((g) => g.key === 'yeni')!;
    expect([yeni.empty, yeni.subs[0].label]).toEqual([true, 'Alt']);
  });

  it('a renamed or deleted folder moves the way the server moves it', () => {
    expect(movedFolderPath('Pazarlama/Reklamlar', 'Pazarlama', 'Marketing')).toBe('Marketing/Reklamlar');
    expect(movedFolderPath('Pazarlama', 'Pazarlama', null)).toBeNull();
    expect(movedFolderPath('Pazarlama/Reklamlar', 'Pazarlama', null)).toBe('Reklamlar');
    expect(movedFolderPath('Pazarlama/Reklamlar', 'Pazarlama/Reklamlar', null)).toBe('Pazarlama');
    expect(movedFolderPath('Ürün', 'Pazarlama', null)).toBeUndefined();
    // Prefs follow: collapsed and empty sub-folders move with their folder.
    let p = toggleCollapsed(emptyExplorerPrefs(), 'Pazarlama/Reklamlar');
    p = addEmptyGroup(p, 'Pazarlama/Boş', []);
    p = renameGroupInPrefs(p, 'Pazarlama', 'Marketing');
    expect(p.collapsed).toEqual([fold('Marketing/Reklamlar')]);
    expect(p.emptyGroups).toEqual(['Marketing/Boş']);
    expect(removeEmptyGroup(addEmptyGroup(p, 'Marketing', []), 'Marketing').emptyGroups).toEqual([]);
  });

  it('opening a board in a sub-folder opens both levels; the last board out of a sub-folder keeps it', () => {
    let p = toggleCollapsed(toggleCollapsed(emptyExplorerPrefs(), 'Pazarlama'), 'Pazarlama/Funnel');
    p = expandFolder(p, 'Pazarlama/Funnel');
    expect(p.collapsed).toEqual([]);
    expect(keepGroupIfEmptied(emptyExplorerPrefs(), tree, 'q').emptyGroups).toEqual(['Pazarlama/Funnel']);
    // A folder that still has a board in a sub-folder is not kept as empty.
    expect(keepGroupIfEmptied(emptyExplorerPrefs(), tree, 'k').emptyGroups).toEqual([]);
  });

  it('reordering sub-folders stores the whole order, each folder followed by its sub-folders', () => {
    const v = buildExplorer(tree, emptyExplorerPrefs(), '', null);
    const pz = v.groups.find((g) => g.key === 'pazarlama')!;
    const order = composeOrder(v.groups, 'pazarlama', moveGroup(pz.subs, fold('Pazarlama/Reklamlar'), fold('Pazarlama/Funnel'), false));
    expect(order).toEqual(['Ops', 'Ops/Kur', 'Pazarlama', 'Pazarlama/Reklamlar', 'Pazarlama/Funnel', 'Ürün']);
    const resorted = buildExplorer(tree, emptyExplorerPrefs(), '', null, order!);
    expect(resorted.groups.find((g) => g.key === 'pazarlama')!.subs.map((x) => x.label)).toEqual(['Reklamlar', 'Funnel']);
    const tops = composeOrder(v.groups, null, moveGroup(v.groups, 'urun', 'ops', false));
    expect(tops).toEqual(['Ürün', 'Ops', 'Ops/Kur', 'Pazarlama', 'Pazarlama/Funnel', 'Pazarlama/Reklamlar']);
  });

  it('a top name the tree no longer has is kept in place and never walked (no endless loop)', () => {
    const v = buildExplorer(tree, emptyExplorerPrefs(), '', null);
    expect(composeOrder(v.groups, null, ['Gone', 'Ops'])).toEqual(['Gone', 'Ops', 'Ops/Kur']);
  });
});

describe('deleting an empty folder keeps what the dialog promises', () => {
  it('its empty sub-folders become folders; deleting an empty sub-folder keeps its folder', () => {
    let p = addEmptyGroup(emptyExplorerPrefs(), 'A', []);
    p = addEmptyGroup(p, 'A/B', []);
    expect(renameGroupInPrefs(p, 'A', null).emptyGroups).toEqual(['B']);
    expect(renameGroupInPrefs(p, 'A/B', null).emptyGroups).toEqual(['A']);
  });
});

describe('folders as deep as wanted (whiteboard Tur 2)', () => {
  it('builds every level, each with its depth and its own count', () => {
    const v = buildExplorer([b('d', 'A/B/C/D'), b('c', 'A/B/C'), b('a', 'A')], emptyExplorerPrefs(), '', null);
    const a = v.groups.find((g) => g.key === 'a')!;
    expect([a.depth, a.total]).toEqual([0, 3]);
    const bb = a.subs[0];
    expect([bb.label, bb.depth, bb.total, bb.parent]).toEqual(['B', 1, 2, 'a']);
    const c = bb.subs[0];
    expect([c.label, c.depth, c.total, c.boards.map((x) => x.slug)]).toEqual(['C', 2, 2, ['c']]);
    expect([c.subs[0].label, c.subs[0].depth]).toEqual(['D', 3]);
  });

  it('every prefix of a path is a folder', () => {
    expect(folderPrefixes('A/B/C')).toEqual(['A', 'A/B', 'A/B/C']);
  });

  it('a folder moves anywhere but into itself, its own place, or past 240', () => {
    expect(canMoveFolder('A/B', 'C')).toBe(true);
    expect(canMoveFolder('A/B', null)).toBe(true);
    expect(canMoveFolder('A/B', 'A')).toBe(false); // already there
    expect(canMoveFolder('A', 'A/B/C')).toBe(false); // into itself
    expect(canMoveFolder('A', 'a')).toBe(false);
    const long = `${'abcdefghij/'.repeat(21)}x`; // 232
    expect(canMoveFolder('Q', long)).toBe(true);
    expect(canMoveFolder('Q', long, 10)).toBe(false); // its deepest sub-folder would pass the cap
  });

  it('a board leaving its folder empties it only when no sub-folder holds a board', () => {
    expect(emptiedFolder([b('x', 'A/B'), b('y', 'A/B/C')], 'x')).toBeNull();
    expect(emptiedFolder([b('x', 'A/B'), b('y', 'A')], 'x')).toBe('A/B');
  });
});
