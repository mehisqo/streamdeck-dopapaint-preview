// Confirmed with DopaPaint v2.8.0 layout.list (SRC-105). Used while disconnected.
export const builtinNames = ['3D paint', '2D paint', '2D multi', 'UV edit', 'Brush studio',
  '3D modeling', '3D focus', '3D check', 'Vector timeline'];
const labels = {
  '3D paint':'3Dペイント', '2D paint':'2Dペイント', '2D multi':'2Dマルチ',
  'UV edit':'UV編集', 'Brush studio':'ブラシスタジオ', '3D modeling':'3Dモデリング',
  '3D focus':'3Dフォーカス', '3D check':'3Dチェック', 'Vector timeline':'ベクタータイムライン',
};
export function builtinOptions(rows = builtinNames.map(name => ({name, builtin:true}))) {
  if (!Array.isArray(rows)) throw new Error('レイアウト一覧を読み取れませんでした。');
  const seen = new Set();
  return rows.filter(row => row?.builtin === true && typeof row.name === 'string' && row.name &&
    !seen.has(row.name) && seen.add(row.name)).map(row => ({
      name:row.name, label:labels[row.name] ? `${labels[row.name]}（${row.name}）` : row.name,
    }));
}
export { selectionModes } from './paint-tools.mjs';
