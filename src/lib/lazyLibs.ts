/**
 * Bibliotecas grandes carregadas sob demanda: só são baixadas quando o usuário
 * exporta uma planilha ou gera um PDF, e não na abertura do aplicativo.
 */

export const loadXlsx = () => import('xlsx');

export async function loadJsPdf() {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  return { jsPDF, autoTable };
}

/** Avisa quando a biblioteca não pôde ser baixada (ex.: sem internet) ou a exportação falhou. */
export function reportExportFailure(error: unknown) {
  console.error(error);
  window.alert('Não foi possível gerar o arquivo. Verifique a conexão e tente novamente.');
}
