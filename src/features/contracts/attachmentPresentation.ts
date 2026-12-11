import type { AttachmentCategory } from '@/types/pmbook';

export const ATTACHMENT_CATEGORIES: AttachmentCategory[] = [
  '发票',
  '付款申请书',
  '银行回单',
  '验收证明',
  '合同扫描件',
  '其他材料',
];

export function attachmentCategoryTone(category: AttachmentCategory): string {
  switch (category) {
    case '发票':
      return 'accent';
    case '付款申请书':
      return 'violet';
    case '银行回单':
    case '验收证明':
      return 'ok';
    case '合同扫描件':
      return 'warn';
    default:
      return 'slate';
  }
}
