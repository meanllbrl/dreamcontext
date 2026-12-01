/**
 * The owner's 27 Nov case (Telegram, "eşşek yüküyle yazı var"): the Today-row question as the
 * Super asked it, its description with all five bullets (the cut fifth one completed as in the
 * plan's round 2 text) and both options' notes. Shared by the formatter's golden test, the rich
 * ask's integration test and the evidence script (scripts/verify/telegram-soru-manifest.mjs).
 */
export const GOLDEN_TITLE = 'Today satırları: tıklama tek iş + satırı yazı kutusuna çip olarak koyma';
export const GOLDEN_PROJECT = 'dreamcontext';
export const GOLDEN_REPORT_TITLE = 'Plan raporu · Today satırları';

export const GOLDEN_QUESTION = {
  question: 'Today satırında soru sorma hangi yönle yapılsın?',
  header: 'Today satırı',
  description: [
    'Sorun: Today satırına tıklamak aynı anda iki iş yapıyor (sohbeti filtreliyor ve ayrıntıyı açıyor). Working satırlarını mesaja eklemenin hiç yolu yok, var olan tek düğme de saatin üstünde gizli duruyor.',
    "- Tıklama tek iş yapar: ajanda satırı kendi konuşmasını açar (17 Kas'ta onayladığın filtre), iş satırı canlı sohbetini açar.",
    '- Her satırın ilk satırında görünür bir ↩ düğmesi olur: Write, seni bekleyen satırda Answer (26 Kas kuralın aynen kalıyor). Düğme satırı yazı kutusuna, imlecin olduğu yere renkli bir çip olarak koyar. Liste kıpırdamaz, sohbet filtrelenmez.',
    '- Working satırları (iş ve ekip üyesinin işi) de çip olur; her çip mesajda kendi bölümünü açar, Super her birine ayrı cevap verir.',
    '- Ardı ardına sorma: ↩, yaz, Enter. Ya da üç satırı tek mesajda sor. Bugün satır başına ~4 adım gerekiyor, iş satırında hiç yol yok; A ile 3 adım.',
    "- Senin bir kuralını değiştiriyor: 17 Kas'ta 'ayrıntı bir tık uzakta' demiştin. A'da ayrıntı tıklamayla değil, fare üstünde çıkan ··· ile açılıyor; çünkü tıklama artık tek iş yapıyor.",
  ].join('\n'),
  multiSelect: false,
  options: [
    {
      label: 'Yön A: her satırda ↩ (Önerilen)',
      description: 'Bir satır = bir tık. Görünür, dokunmatik ekranda hep açık. Bedeli: ajanda satırında ayrıntı tıklamayla değil ··· ile açılır.',
      preview: '<div class="dc-card">A</div>',
    },
    {
      label: 'Yön B: seç, sonra toplu sor',
      description: 'Satırlarda düğme yok. Dairenin üstüne gelince kutucuk çıkar, işaretlenen satırlar alttaki ↩ Write çubuğuyla tek seferde çip olur. Bedeli: bir satır için 2 tık fazla, eylem yine gizli.',
      preview: '<div class="dc-card">B</div>',
    },
  ],
};
