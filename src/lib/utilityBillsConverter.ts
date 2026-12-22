/**
 * Conversor Especial de Contas de Energia Elétrica e Água/Saneamento
 * Transforma documentos lançados erroneamente em C100/C170/C190 (Modelo 01)
 * nos registros corretos C500 e C590 (Modelos 06 e 29) conforme o Guia Prático EFD ICMS/IPI.
 */

import { SpedLine } from '../types';
import layout from './pvaLayout.json';
import { parseFloatSped, formatFloatSped } from './spedParser';
import { recalculateAllSpedTotalizers } from './spedExporter';

export type UtilityType = 'ENERGIA' | 'AGUA';

export interface UtilityCandidateInvoice {
  c100LineNumber: number;
  c100Id: number;
  docNum: string;
  serie: string;
  subSerie?: string;
  dtDoc: string;
  dtEntrada: string;
  codPart: string;
  partRazaoSocial: string;
  partCnpjCpf: string;
  cfops: string[];
  suggestedType: UtilityType;
  suggestedModel: '06' | '29';
  selectedModel: '06' | '29';
  vlDoc: number;
  vlBcIcms: number;
  vlIcms: number;
  vlPis: number;
  vlCofins: number;
  c170Count: number;
  c190Count: number;
  childLineIds: number[];
  detectionReason: string;
  selected: boolean;
}

export interface UtilityConversionConfig {
  c100Id: number;
  docNum: string;
  model: '06' | '29';
  type: UtilityType;
  codConsumo?: string; // padrão '01' Comercial
  tpLigacao?: string; // padrão '3' Trifásica para energia, vazio para água
  codGrupoTensao?: string; // padrão '06' para energia, vazio para água
}

export interface UtilityConversionResult {
  updatedLines: SpedLine[];
  convertedCount: number;
  skippedInvoices: Array<{ docNum: string; reason: string }>;
  removedRecordsCount: Record<string, number>;
  addedRecordsCount: Record<string, number>;
  convertedInvoices: {
    docNum: string;
    partNome: string;
    type: UtilityType;
    model: string;
    vlDoc: number;
  }[];
}

// CFOPs oficiais de Energia Elétrica
export const CFOP_ENERGIA = [
  '1251', '1252', '1253', '1254', '1255', '1256', '1257',
  '2251', '2252', '2253', '2254', '2255', '2256', '2257',
  '3251'
];

// Concessionárias conhecidas de Energia Elétrica (Brasil)
export const KEYWORDS_ENERGIA_PARTICIPANTES = [
  'EDP',
  'SANTA MARIA',
  'ENEL',
  'CPFL',
  'LIGHT',
  'CEMIG',
  'EQUATORIAL',
  'COELBA',
  'NEOENERGIA',
  'ELEKTRO',
  'COPEL',
  'CELESC',
  'RGE',
  'CEB',
  'CERON',
  'ELETROPAULO',
  'AMAZONAS ENERGIA',
  'ENERGISA',
  'DISTRIBUICAO DE ENERGIA',
  'DISTRIBUIDORA DE ENERGIA',
  'ELETRICA',
  'FORCA E LUZ',
  'LUZ E FORCA'
];

// Concessionárias e termos conhecidos de Água e Saneamento
export const KEYWORDS_AGUA_PARTICIPANTES = [
  'CESAN',
  'SABESP',
  'COPASA',
  'SANEPAR',
  'CORSAN',
  'COMPESA',
  'EMBASA',
  'SANEAGO',
  'CAESB',
  'DESO',
  'CASAN',
  'CEDAE',
  'AGUAS DO',
  'AGUAS DE',
  'SANEAMENTO',
  'AGUA E ESGOTO',
  'AGUAS GUARIROBA',
  'AGUAS DO RIO',
  'SAAE',
  'DAE',
  'SANESUL',
  'BRK',
  'CAEMA',
  'COSANPA',
  'AGEPISA',
  'CAERD',
  'CAERN',
  'CAGECE',
  'CAGEPA',
  'CASAL',
  'DEP'
];

interface ParticipantInfo {
  nome: string;
  cnpjCpf: string;
}

/**
 * Detecta notas fiscais em C100 que pertencem a contas de energia elétrica ou água/saneamento
 */
export function detectUtilityCandidateInvoices(lines: SpedLine[]): UtilityCandidateInvoice[] {
  // 1. Mapeia cadastro de participantes 0150
  const participantsMap = new Map<string, ParticipantInfo>();
  for (const line of lines) {
    if (line.reg === '0150') {
      const codPart = line.fields[0] || '';
      const nome = line.fields[1] || '';
      const cnpj = line.fields[3] || '';
      const cpf = line.fields[4] || '';
      participantsMap.set(codPart, {
        nome,
        cnpjCpf: cnpj || cpf || '',
      });
    }
  }

  // 2. Mapeia observações 0460
  const obsMap = new Map<string, string>();
  for (const line of lines) {
    if (line.reg === '0460') {
      const codObs = line.fields[0] || '';
      const txt = line.fields[1] || '';
      obsMap.set(codObs, txt.toUpperCase());
    }
  }

  const candidates: UtilityCandidateInvoice[] = [];

  let currentC100: SpedLine | null = null;
  let currentChildren: SpedLine[] = [];

  const evaluateAndPushCurrent = () => {
    if (!currentC100) return;

    // Se já estiver em C500, ignora (já está no modelo correto)
    const codMod = currentC100.fields[3] || '';
    if (codMod !== '01' && codMod !== '00' && codMod !== '1B') {
      // Se não for modelo mercantil antigo 01/1B/00, ignora
      return;
    }

    const codPart = currentC100.fields[2] || '';
    const partInfo = participantsMap.get(codPart);
    const partNome = (partInfo?.nome || '').toUpperCase();
    const partCnpjCpf = partInfo?.cnpjCpf || '';

    const c170Lines = currentChildren.filter(c => c.reg === 'C170');
    const c190Lines = currentChildren.filter(c => c.reg === 'C190');
    const c110Lines = currentChildren.filter(c => c.reg === 'C110');

    // CFOPs encontrados nos itens e analítico
    const cfopsSet = new Set<string>();
    for (const c170 of c170Lines) {
      const cfop = c170.fields[9] || '';
      if (cfop) cfopsSet.add(cfop);
    }
    for (const c190 of c190Lines) {
      const cfop = c190.fields[1] || '';
      if (cfop && cfop !== '0000') cfopsSet.add(cfop);
    }

    const cfops = Array.from(cfopsSet);

    // Verificação de observações em C110 ou no C170
    const hasWaterObsInC110 = c110Lines.some(c110 => {
      const codInf = c110.fields[0] || '';
      const txt = (c110.fields[1] || '').toUpperCase();
      return txt.includes('AGUA') || txt.includes('ESGOTO') || txt.includes('SANEAMENTO');
    });

    const hasWaterObsInC170 = c170Lines.some(c170 => {
      const codNat = c170.fields[10] || ''; // campo COD_NAT
      const obsTxt = obsMap.get(codNat) || '';
      return codNat.includes('E110') || obsTxt.includes('AGUA') || obsTxt.includes('ESGOTO');
    });

    // Detectores de Energia
    const hasEnergyCfop = cfops.some(c => CFOP_ENERGIA.includes(c));
    const hasEnergyName = KEYWORDS_ENERGIA_PARTICIPANTES.some(kw => partNome.includes(kw));

    // Detectores de Água
    const hasWaterName = KEYWORDS_AGUA_PARTICIPANTES.some(kw => partNome.includes(kw));
    const isWater = hasWaterName || hasWaterObsInC110 || hasWaterObsInC170;

    let isCandidate = false;
    let suggestedType: UtilityType = 'ENERGIA';
    let suggestedModel: '06' | '29' = '06';
    let detectionReason = '';

    if (isWater) {
      isCandidate = true;
      suggestedType = 'AGUA';
      suggestedModel = '29';
      detectionReason = hasWaterName 
        ? `Fornecedor identificado como concessionária de saneamento/água (${partNome})`
        : `Lançamento identificado com histórico de água/esgoto (${cfops.join(', ')})`;
    } else if (hasEnergyCfop || hasEnergyName) {
      isCandidate = true;
      suggestedType = 'ENERGIA';
      suggestedModel = '06';
      detectionReason = hasEnergyCfop 
        ? `CFOP de Energia Elétrica (${cfops.filter(c => CFOP_ENERGIA.includes(c)).join(', ')})`
        : `Concessionária de energia elétrica (${partNome})`;
    }

    if (isCandidate) {
      const docNum = currentC100.fields[6] || `DOC-${currentC100.lineNumber}`;
      const serie = currentC100.fields[5] || '';
      const dtDoc = currentC100.fields[8] || '';
      const dtEntrada = currentC100.fields[9] || '';
      const vlDoc = parseFloatSped(currentC100.fields[10]);
      const vlBcIcms = parseFloatSped(currentC100.fields[19]);
      const vlIcms = parseFloatSped(currentC100.fields[20]);
      const vlPis = parseFloatSped(currentC100.fields[24]);
      const vlCofins = parseFloatSped(currentC100.fields[25]);

      candidates.push({
        c100LineNumber: currentC100.lineNumber,
        c100Id: currentC100.id,
        docNum,
        serie,
        dtDoc,
        dtEntrada,
        codPart,
        partRazaoSocial: partInfo?.nome || `Participante ${codPart}`,
        partCnpjCpf,
        cfops,
        suggestedType,
        suggestedModel,
        selectedModel: suggestedModel,
        vlDoc,
        vlBcIcms,
        vlIcms,
        vlPis,
        vlCofins,
        c170Count: c170Lines.length,
        c190Count: c190Lines.length,
        childLineIds: currentChildren.map(c => c.id),
        detectionReason,
        selected: true // Marcado por padrão para agilizar o trabalho do contador
      });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.reg === 'C100') {
      evaluateAndPushCurrent();
      currentC100 = line;
      currentChildren = [];
    } else if (currentC100) {
      // Registros filhos de C100
      if (line.reg.startsWith('C1') || ['C110', 'C111', 'C112', 'C113', 'C114', 'C115', 'C116', 'C120', 'C130', 'C140', 'C141', 'C160', 'C165', 'C170', 'C190', 'C195', 'C197'].includes(line.reg)) {
        currentChildren.push(line);
      } else {
        // Encerra C100 se encontrou outro registro pai ou encerramento
        evaluateAndPushCurrent();
        currentC100 = null;
        currentChildren = [];
      }
    }
  }

  evaluateAndPushCurrent();

  return candidates;
}

const blockCLayout = new Map(layout.records.filter(record => record.id.startsWith('C')).map(record => [record.id, record]));

function blockCBounds(lines: SpedLine[]): [number, number] | undefined {
  const header = lines.find(line => line.reg === '0000');
  if (header && !layout.versions.includes(header.fields[0]?.trim())) return;
  const start = lines.findIndex(line => line.reg === 'C001');
  const end = lines.findIndex(line => line.reg === 'C990');
  if (start < 0 || start >= end) return;
  // Um bloco truncado ou duplicado não oferece um destino seguro.
  if (lines.some((line, i) => line.reg.startsWith('C') && (i < start || i > end)
      || (line.reg === 'C001' && i !== start) || (line.reg === 'C990' && i !== end))) return;
  return [start, end];
}

/** Ordena irmãos pelo catálogo, mantendo os descendentes junto ao pai e preservando o TXT.
 * Se houver uma quebra de hierarquia, registro desconhecido ou bloco incompleto, não adivinha o vínculo. */
export function reorganizeBlockCStructure(lines: SpedLine[]): SpedLine[] {
  const bounds = blockCBounds(lines);
  if (!bounds) return lines;
  const [start, end] = bounds;
  interface Group { line: SpedLine; order: number; children: Group[] }
  const root: Group = { line: lines[start], order: 0, children: [] };
  const stack = [root];
  for (let i = start + 1; i < end; i++) {
    const line = lines[i];
    const record = blockCLayout.get(line.reg);
    if (!record) return lines;
    while (stack.length && stack[stack.length - 1].line.reg !== record.parent) stack.pop();
    if (!stack.length) return lines;
    const group: Group = { line, order: record.order, children: [] };
    stack[stack.length - 1].children.push(group);
    stack.push(group);
  }
  const ordered: SpedLine[] = [];
  const visit = (group: Group) => {
    ordered.push(group.line);
    group.children.sort((a, b) => a.order - b.order).forEach(visit);
  };
  visit(root);
  if (ordered.every((line, i) => line === lines[start + i])) return lines;
  return lines.slice(0, start).concat(ordered, lines.slice(end)).map((line, i) =>
    line.lineNumber === i + 1 ? line : { ...line, lineNumber: i + 1 });
}

/**
 * Converte notas fiscais selecionadas de C100 para C500 e C590,
 * eliminando filhos C110/C140/C141/C170/C190 e recalculando totalizadores do SPED.
 */
export function convertUtilityInvoices(
  lines: SpedLine[],
  conversionConfigs: UtilityConversionConfig[]
): UtilityConversionResult {
  const configMap = new Map<number, UtilityConversionConfig>();
  for (const cfg of conversionConfigs) {
    configMap.set(cfg.c100Id, cfg);
  }

  const skippedInvoices: UtilityConversionResult['skippedInvoices'] = [];
  const bounds = blockCBounds(lines);
  let updatedLines: SpedLine[] = [];
  const newUtilityBlocks: SpedLine[] = [];
  const removedRecordsCount: Record<string, number> = {};
  const addedRecordsCount: Record<string, number> = {};
  const convertedInvoices: {
    docNum: string;
    partNome: string;
    type: UtilityType;
    model: string;
    vlDoc: number;
  }[] = [];

  let nextId = lines.reduce((maxId, line) => Math.max(maxId, line.id), 100000) + 1;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'C100' && configMap.has(line.id)) {
      const cfg = configMap.get(line.id)!;
      const c100Line = line;

      // Coleta todos os filhos deste C100
      const children: SpedLine[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const nextReg = lines[j].reg;
        if (nextReg.startsWith('C1') && nextReg !== 'C100') {
          children.push(lines[j]);
          j++;
        } else {
          break;
        }
      }

      const c190Lines = children.filter(c => c.reg === 'C190');
      const c170Lines = children.filter(c => c.reg === 'C170');
      const analyticsSource = c190Lines.length ? c190Lines : c170Lines;
      const unsupported = children.find(child => !['C110', 'C140', 'C141', 'C170', 'C190'].includes(child.reg));
      const invalidClassification = analyticsSource.some(child => {
        const analytic = child.reg === 'C190';
        return !/^\d{3}$/.test(child.fields[analytic ? 0 : 8] ?? '')
          || !/^[123567]\d{3}$/.test(child.fields[analytic ? 1 : 9] ?? '');
      });
      // Não transfira um cabeçalho de ICMS-ST positivo com analíticos zerados (ou vice-versa).
      const unmatchedSt = [[21, 6, 14], [22, 7, 16]].some(([headerIndex, analyticIndex, itemIndex]) => {
        const cents = (value: string) => Math.round(parseFloatSped(value) * 100);
        const total = analyticsSource.reduce((sum, row) => sum + cents(row.fields[row.reg === 'C190' ? analyticIndex : itemIndex]), 0);
        return cents(c100Line.fields[headerIndex]) !== total;
      });
      const boundary = lines[j]?.reg;
      const reason = !bounds || i <= bounds[0] || j > bounds[1]
        || (boundary !== 'C990' && blockCLayout.get(boundary)?.parent !== 'C001') ? 'Limites do documento/bloco C não reconhecidos.'
        : unsupported ? `Registro ${unsupported.reg} sem conversão segura para a fatura.`
        : !analyticsSource.length ? 'Sem C170 ou C190 para determinar a classificação fiscal.'
        : invalidClassification ? 'CST ou CFOP ausente/inválido na origem; confira o documento.'
        : unmatchedSt ? 'ICMS-ST do cabeçalho diverge dos itens ou analíticos; confira o documento.' : '';
      if (reason) {
        skippedInvoices.push({ docNum: c100Line.fields[6] || cfg.docNum, reason });
        for (let k = i; k < j; k++) updatedLines.push(lines[k]);
        i = j;
        continue;
      }

      // Registra remoções para estatísticas
      removedRecordsCount['C100'] = (removedRecordsCount['C100'] || 0) + 1;
      for (const child of children) {
        removedRecordsCount[child.reg] = (removedRecordsCount[child.reg] || 0) + 1;
      }

      // 1. Extração dos dados do C100
      const indOper = c100Line.fields[0] || '';
      const indEmit = c100Line.fields[1] || '';
      const codPart = c100Line.fields[2] || '';
      const codMod = cfg.model; // '06' ou '29'
      const codSit = c100Line.fields[4] || '';
      const ser = c100Line.fields[5] || '';
      const sub = '';
      const codCons = cfg.codConsumo || '';
      const numDoc = c100Line.fields[6] || '';
      const dtDoc = c100Line.fields[8] || '';
      const dtES = c100Line.fields[9] || '';

      // Formatação numérica conforme padrão PVA ("0" para zero, "X,XX" para valores positivos)
      const formatAmount = (val: number | string | undefined): string => {
        if (val === undefined || val === null || val === '') return '0';
        const num = typeof val === 'number' ? val : parseFloatSped(val);
        if (Math.abs(num) < 0.001) return '0';
        return formatFloatSped(num);
      };

      const vlDocNum = parseFloatSped(c100Line.fields[10]);
      const vlDescNum = parseFloatSped(c100Line.fields[12]);
      const vlFornNum = vlDocNum - vlDescNum > 0 ? (vlDocNum - vlDescNum) : vlDocNum;

      const vlDoc = formatAmount(vlDocNum);
      const vlDesc = formatAmount(vlDescNum);
      const vlForn = formatAmount(vlFornNum);
      const vlServNt = '0';
      const vlTerc = '0';
      const vlDa = formatAmount(c100Line.fields[13]);
      const vlBcIcms = formatAmount(c100Line.fields[19]);
      const vlIcms = formatAmount(c100Line.fields[20]);
      const vlBcIcmsSt = formatAmount(c100Line.fields[21]);
      const vlIcmsSt = formatAmount(c100Line.fields[22]);
      const codInf = '';
      const vlPis = formatAmount(c100Line.fields[24]);
      const vlCofins = formatAmount(c100Line.fields[25]);
      const tpLigacao = cfg.tpLigacao || '';
      const codGrupoTensao = cfg.codGrupoTensao || '';

      // Monta exatamente os 39 campos do registro C500 conforme o layout oficial do PVA (Ato COTEPE 020):
      // ['IND_OPER', 'IND_EMIT', 'COD_PART', 'COD_MOD', 'COD_SIT', 'SER', 'SUB', 'COD_CONS', 'NUM_DOC', 'DT_DOC', 'DT_E_S', 'VL_DOC', 'VL_DESC', 'VL_FORN', 'VL_SERV_NT', 'VL_TERC', 'VL_DA', 'VL_BC_ICMS', 'VL_ICMS', 'VL_BC_ICMS_ST', 'VL_ICMS_ST', 'COD_INF', 'VL_PIS', 'VL_COFINS', 'TP_LIGACAO', 'COD_GRUPO_TENSAO', 'CHV_DOCE', 'FIN_DOCE', 'CHV_DOCE_REF', 'IND_DEST', 'COD_MUN_DEST', 'COD_CTA', 'COD_MOD_DOC_REF', 'HASH_DOC_REF', 'SER_DOC_REF', 'NUM_DOC_REF', 'MES_DOC_REF', 'ENER_INJET', 'OUTRAS_DED']
      const c500Fields: string[] = [
        indOper,          // 1. IND_OPER (ex: "0")
        indEmit,          // 2. IND_EMIT (ex: "1")
        codPart,          // 3. COD_PART (ex: "1210")
        codMod,           // 4. COD_MOD (ex: "06" ou "29")
        codSit,           // 5. COD_SIT (ex: "00")
        ser,              // 6. SER (ex: "000")
        sub,              // 7. SUB
        codCons,          // 8. COD_CONS
        numDoc,           // 9. NUM_DOC
        dtDoc,            // 10. DT_DOC
        dtES,             // 11. DT_E_S
        vlDoc,            // 12. VL_DOC
        vlDesc,           // 13. VL_DESC
        vlForn,           // 14. VL_FORN
        vlServNt,         // 15. VL_SERV_NT
        vlTerc,           // 16. VL_TERC
        vlDa,             // 17. VL_DA
        vlBcIcms,         // 18. VL_BC_ICMS
        vlIcms,           // 19. VL_ICMS
        vlBcIcmsSt,       // 20. VL_BC_ICMS_ST
        vlIcmsSt,         // 21. VL_ICMS_ST
        codInf,           // 22. COD_INF
        vlPis,            // 23. VL_PIS
        vlCofins,         // 24. VL_COFINS
        tpLigacao,        // 25. TP_LIGACAO
        codGrupoTensao,   // 26. COD_GRUPO_TENSAO
        '',               // 27. CHV_DOCE
        '',               // 28. FIN_DOCE
        '',               // 29. CHV_DOCE_REF
        '',               // 30. IND_DEST
        '',               // 31. COD_MUN_DEST
        '',               // 32. COD_CTA
        '',               // 33. COD_MOD_DOC_REF
        '',               // 34. HASH_DOC_REF
        '',               // 35. SER_DOC_REF
        '',               // 36. NUM_DOC_REF
        '',               // 37. MES_DOC_REF
        '',               // 38. ENER_INJET
        ''                // 39. OUTRAS_DED
      ];

      const c500Raw = `|C500|${c500Fields.join('|')}|`;
      const c500Line: SpedLine = {
        id: nextId++,
        lineNumber: 0,
        reg: 'C500',
        fields: c500Fields,
        raw: c500Raw,
        parentDoc: numDoc
      };

      newUtilityBlocks.push(c500Line);
      addedRecordsCount['C500'] = (addedRecordsCount['C500'] || 0) + 1;

      // 2. Geração dos registros analíticos C590 (10 campos)
      // Layout C590: ['CST_ICMS', 'CFOP', 'ALIQ_ICMS', 'VL_OPR', 'VL_BC_ICMS', 'VL_ICMS', 'VL_BC_ICMS_ST', 'VL_ICMS_ST', 'VL_RED_BC', 'COD_OBS']
      if (c190Lines.length > 0) {
        // Converte C190 para C590
        for (const c190 of c190Lines) {
          const cstIcms = c190.fields[0];
          const cfop = c190.fields[1];
          const aliqIcms = formatAmount(c190.fields[2]);
          const vlOpr = formatAmount(c190.fields[3]);
          const vlBcIcmsField = formatAmount(c190.fields[4]);
          const vlIcmsField = formatAmount(c190.fields[5]);
          const vlBcIcmsStField = formatAmount(c190.fields[6]);
          const vlIcmsStField = formatAmount(c190.fields[7]);
          const vlRedBc = formatAmount(c190.fields[8]);
          // No C190 o campo 9 é VL_IPI e o campo 10 é COD_OBS. No C590 não há VL_IPI!
          const codObs = c190.fields[10] || '';

          const c590Fields: string[] = [
            cstIcms,
            cfop,
            aliqIcms,
            vlOpr,
            vlBcIcmsField,
            vlIcmsField,
            vlBcIcmsStField,
            vlIcmsStField,
            vlRedBc,
            codObs
          ];

          const c590Raw = `|C590|${c590Fields.join('|')}|`;
          const c590Line: SpedLine = {
            id: nextId++,
            lineNumber: 0,
            reg: 'C590',
            fields: c590Fields,
            raw: c590Raw,
            parentId: c500Line.id,
            parentDoc: numDoc
          };

          newUtilityBlocks.push(c590Line);
          addedRecordsCount['C590'] = (addedRecordsCount['C590'] || 0) + 1;
        }
      } else {
        // Se a nota não tinha C190 mas tinha C170, agrupa os C170 por CST/CFOP/Alíquota
        const groupedMap = new Map<string, {
          cst: string;
          cfop: string;
          aliq: number;
          vlOpr: number;
          bcIcms: number;
          vlIcms: number;
          bcIcmsSt: number;
          vlIcmsSt: number;
        }>();

        for (const c170 of c170Lines) {
          const cst = c170.fields[8];
          const cfop = c170.fields[9];
          const aliq = parseFloatSped(c170.fields[12]);
          const key = `${cst}|${cfop}|${aliq.toFixed(2)}`;

          const vlItem = parseFloatSped(c170.fields[5]);
          const bc = parseFloatSped(c170.fields[11]);
          const icms = parseFloatSped(c170.fields[13]);
          const bcSt = parseFloatSped(c170.fields[14]);
          const icmsSt = parseFloatSped(c170.fields[16]);

          const existing = groupedMap.get(key) || {
            cst,
            cfop,
            aliq,
            vlOpr: 0,
            bcIcms: 0,
            vlIcms: 0,
            bcIcmsSt: 0,
            vlIcmsSt: 0
          };

          existing.vlOpr += vlItem;
          existing.bcIcms += bc;
          existing.vlIcms += icms;
          existing.bcIcmsSt += bcSt;
          existing.vlIcmsSt += icmsSt;
          groupedMap.set(key, existing);
        }

        for (const item of groupedMap.values()) {
          const c590Fields = [
            item.cst,
            item.cfop,
            formatAmount(item.aliq),
            formatAmount(item.vlOpr),
            formatAmount(item.bcIcms),
            formatAmount(item.vlIcms),
            formatAmount(item.bcIcmsSt),
            formatAmount(item.vlIcmsSt),
            '0',
            ''
          ];

          const c590Line: SpedLine = {
            id: nextId++,
            lineNumber: 0,
            reg: 'C590',
            fields: c590Fields,
            raw: `|C590|${c590Fields.join('|')}|`,
            parentId: c500Line.id,
            parentDoc: numDoc
          };
          newUtilityBlocks.push(c590Line);
          addedRecordsCount['C590'] = (addedRecordsCount['C590'] || 0) + 1;
        }
      }

      convertedInvoices.push({
        docNum: numDoc,
        partNome: codPart,
        type: cfg.type,
        model: codMod,
        vlDoc: parseFloatSped(vlDoc)
      });

      // Pula todos os filhos processados (são removidos da posição anterior entre os C100)
      i = j;
    } else {
      updatedLines.push(line);
      i++;
    }
  }

  // Inserir antes do primeiro documento posterior ao C500 (ou C990) não divide
  // árvores C500/C590/C591 nem ordena documentos preexistentes.
  if (newUtilityBlocks.length) {
    const insertIndex = updatedLines.findIndex(line => line.reg === 'C990'
      || (blockCLayout.get(line.reg)?.parent === 'C001'
        && blockCLayout.get(line.reg)!.order > blockCLayout.get('C500')!.order));
    updatedLines = updatedLines.slice(0, insertIndex).concat(newUtilityBlocks, updatedLines.slice(insertIndex));
  }

  return {
    updatedLines: convertedInvoices.length > 0
      ? recalculateAllSpedTotalizers(updatedLines)
      : lines,
    convertedCount: convertedInvoices.length,
    skippedInvoices,
    removedRecordsCount,
    addedRecordsCount,
    convertedInvoices
  };
}
