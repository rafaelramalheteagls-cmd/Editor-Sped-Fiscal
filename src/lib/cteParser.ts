/**
 * Parser de XML de Conhecimento de Transporte Eletrônico (CT-e)
 * e integrador nos registros do Bloco D do SPED Fiscal.
 */

import { CteData, CteIcmsMode, SpedLine } from '../types';
import { formatFloatSped } from './spedParser';
import { SPED_LAYOUT } from './spedLayout';
import { normalizeCnpj, parseSpedDate } from './spedValidationRules';
import { getUnsupportedFiscalLayoutNotice, hasMultipleIcmsAssessments, MULTIPLE_ICMS_ASSESSMENTS_NOTICE, syncE110WithAnaliticos } from './spedFiscalSync';

const d100KeyIndex = SPED_LAYOUT.D100.indexOf('CHV_CTE');

// Letters are confined to the CNPJ base; the series, model, number and DV stay numeric.
function assertSupportedCte(key: string, type: string, xmlModel?: string) {
  if (!/^\d{6}[A-Z0-9]{12}\d{26}$/.test(key)) {
    throw new Error('A chave de acesso do CT-e deve ter 44 posições; apenas a base do CNPJ admite letras.');
  }
  if (key.slice(20, 22) !== '57' || (xmlModel !== undefined && xmlModel !== '57')) {
    throw new Error('A importação suporta somente o modelo 57 (CT-e).');
  }
  if (type !== '0') {
    throw new Error('A importação suporta somente CT-e normal (tpCTe=0). Tipo ausente, complementar, de anulação ou substituto não pode ser lançado como normal.');
  }
}

/**
 * Faz o parsing de string XML do CT-e 3.00 ou 4.00
 */
export function parseCteXml(xmlText: string): CteData {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'text/xml');

  const parserError = xmlDoc.getElementsByTagName('parsererror');
  if (parserError.length > 0) {
    throw new Error('Arquivo XML inválido ou corrompido.');
  }

  const child = (parent: Element | undefined, name: string) =>
    Array.from(parent?.children ?? []).find(element => element.localName === name);
  const getTagValue = (tagName: string, context?: Element): string => child(context, tagName)?.textContent?.trim() ?? '';
  const taxIdOf = (element?: Element) => getTagValue('CNPJ', element) || getTagValue('CPF', element);

  const infCte = xmlDoc.getElementsByTagNameNS('*', 'infCte')[0];
  let chvCte = '';
  if (infCte && infCte.getAttribute('Id')) {
    chvCte = (infCte.getAttribute('Id') || '').replace(/^CTe/, '').trim();
  }

  const ide = child(infCte, 'ide');
  const tpCTe = getTagValue('tpCTe', ide);
  assertSupportedCte(chvCte, tpCTe, getTagValue('mod', ide));
  const emit = child(infCte, 'emit');
  const dest = child(infCte, 'dest');
  const vPrestEl = child(infCte, 'vPrest');
  const toma3 = child(ide, 'toma3');
  const toma4 = child(ide, 'toma4');
  const partyTag = new Map([['0', 'rem'], ['1', 'exped'], ['2', 'receb'], ['3', 'dest']]).get(getTagValue('toma', toma3));
  const tomador = partyTag ? child(infCte, partyTag) : getTagValue('toma', toma4) === '4' ? toma4 : undefined;

  const nCT = getTagValue('nCT', ide);
  const serie = getTagValue('serie', ide) || '1';
  const dhEmi = getTagValue('dhEmi', ide);
  const cfop = getTagValue('CFOP', ide) || '2353';
  const modal = getTagValue('modal', ide) || '01';
  const cMunIni = getTagValue('cMunIni', ide);
  const xMunIni = getTagValue('xMunIni', ide);
  const cMunFim = getTagValue('cMunFim', ide);
  const xMunFim = getTagValue('xMunFim', ide);

  const vTPrest = getTagValue('vTPrest', vPrestEl) || getTagValue('vRec', vPrestEl);
  const vPrest = Number(vTPrest);
  if (!/^\d+(?:\.\d{1,2})?$/.test(vTPrest) || !Number.isSafeInteger(Math.round(vPrest * 100))) {
    throw new Error('O XML não contém um valor válido para a prestação do CT-e.');
  }

  const icmsXml = Array.from(infCte.getElementsByTagName('*')).find(element => element.localName === 'ICMS' && element.parentElement?.localName === 'imp');
  const groups = Array.from(icmsXml?.children ?? []);
  const group = groups.length === 1 ? groups[0] : undefined;
  const icmsField = (name: string): string =>
    Array.from(group?.children ?? []).find(element => element.localName === name)?.textContent?.trim() ?? '';
  const taxNumber = (name: string): number | undefined => {
    const value = icmsField(name);
    const parsed = Number(value);
    return /^\d+(?:\.\d{1,2})?$/.test(value) && Number.isSafeInteger(Math.round(parsed * 100)) ? parsed : undefined;
  };
  const icms = icmsXml ? {
    group: group?.localName || 'ICMS',
    cst: icmsField('CST'),
    base: taxNumber('vBC'),
    rate: taxNumber('pICMS'),
    tax: taxNumber('vICMS'),
  } : undefined;

  const emitCnpj = taxIdOf(emit);
  const emitIe = getTagValue('IE', emit);
  const emitNome = getTagValue('xNome', emit);
  const enderEmit = child(emit, 'enderEmit');

  const emitData = {
    cnpj: emitCnpj,
    ie: emitIe,
    xNome: emitNome,
    xLgr: getTagValue('xLgr', enderEmit),
    nro: getTagValue('nro', enderEmit),
    xBairro: getTagValue('xBairro', enderEmit),
    cMun: getTagValue('cMun', enderEmit),
    xMun: getTagValue('xMun', enderEmit),
    cep: getTagValue('CEP', enderEmit),
    uf: getTagValue('UF', enderEmit),
    rntrc: infCte.getElementsByTagNameNS('*', 'RNTRC')[0]?.textContent?.trim(),
  };

  const destCnpj = taxIdOf(dest);
  const destIe = getTagValue('IE', dest);
  const destNome = getTagValue('xNome', dest);

  return {
    tpCTe,
    chvCte,
    nCT,
    serie,
    dhEmi,
    tomador: { documento: taxIdOf(tomador), nome: getTagValue('xNome', tomador) },
    cfop,
    vPrest,
    icms,
    modal,
    cMunIni,
    xMunIni,
    cMunFim,
    xMunFim,
    emit: emitData,
    dest: {
      cnpj: destCnpj,
      ie: destIe,
      xNome: destNome,
    },
  };
}

/**
 * Converte data ISO 8601 (ex: 2026-04-06T10:30:00-03:00) para DDMMAAAA do SPED
 */
function convertIsoDateToSped(iso: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(iso);
  return parts ? parts[3] + parts[2] + parts[1] : '';
}

function validateCteForSped(lines: SpedLine[], cte: CteData, serviceDate: string) {
  const fields = lines.find(line => line.reg === '0000')?.fields;
  const cleanTaxId = (value: string | undefined) => value?.replace(/[\s./-]/g, '') ?? '';
  const declarant = cleanTaxId(fields?.[5]?.trim() || fields?.[6]);
  const customer = cleanTaxId(cte.tomador?.documento);
  const hasTaxId = (value: string) => /^(?:\d{11}|[0-9A-Z]{12}\d{2})$/.test(value) && /[^0]/.test(value);
  if (!hasTaxId(declarant)) throw new Error('Confira o CNPJ ou CPF do declarante no registro 0000.');
  if (!hasTaxId(customer)) throw new Error('O XML não identifica o tomador do serviço por CNPJ ou CPF.');
  if (customer !== declarant) throw new Error('O tomador do CT-e é diferente do declarante do SPED aberto.');

  const begin = parseSpedDate(fields?.[2] ?? '');
  const end = parseSpedDate(fields?.[3] ?? '');
  if (!begin || !end || begin > end) throw new Error('Confira o período do SPED no registro 0000.');
  const dtDoc = convertIsoDateToSped(cte.dhEmi);
  const dtAp = convertIsoDateToSped(serviceDate);
  const issueDate = parseSpedDate(dtDoc);
  const acquisitionDate = parseSpedDate(dtAp);
  if (!issueDate) throw new Error('O XML não informa uma data de emissão válida.');
  if (!acquisitionDate || acquisitionDate < begin || acquisitionDate > end) {
    throw new Error('Informe uma data de aquisição ou prestação dentro do período do SPED.');
  }
  if (acquisitionDate < issueDate) throw new Error('A data de aquisição ou prestação é anterior à emissão do CT-e.');
  return { dtDoc, dtAp };
}

export function getCteIcmsAssessmentNotice(lines: SpedLine[]): string | undefined {
  const layoutNotice = getUnsupportedFiscalLayoutNotice(lines);
  if (layoutNotice) return layoutNotice;
  if (!lines.some(line => line.reg === 'E110')) return 'O SPED está sem registro E110. Confira a apuração do ICMS após integrar o CT-e.';
  if (hasMultipleIcmsAssessments(lines)) return MULTIPLE_ICMS_ASSESSMENTS_NOTICE;
}

export function canImportCteIcms(cte: CteData): cte is CteData & { icms: Required<NonNullable<CteData['icms']>> } {
  const icms = cte.icms;
  if (!icms || !['ICMS00', 'ICMS20', 'ICMS90'].includes(icms.group) || !/^\d{2}$/.test(icms.cst)) return false;
  return [icms.base, icms.rate, icms.tax].every(value => value !== undefined && value >= 0
    && Number.isSafeInteger(Math.round(value * 100))) && (icms.rate ?? Infinity) <= 100;
}

/** Integra os dados de um CT-e importado gerando 0150, D100 e D190. */
export function integrateCteIntoSped(
  lines: SpedLine[],
  cte: CteData,
  icmsMode?: CteIcmsMode,
  serviceDate = cte.dhEmi,
): { updatedLines: SpedLine[]; message: string } {
  const accessKey = cte.chvCte.trim();
  assertSupportedCte(accessKey, cte.tpCTe);
  const existing = lines.find(line => line.reg === 'D100'
    && line.fields[d100KeyIndex]?.replace(/[\s.-]/g, '') === accessKey);
  if (existing) throw new Error('Este CT-e já consta no SPED no registro D100 da linha ' + existing.lineNumber + '.');
  const { dtDoc, dtAp } = validateCteForSped(lines, cte, serviceDate);

  if (cte.icms && !icmsMode) throw new Error('Escolha como o ICMS desse CT-e deve entrar no SPED.');
  const importedIcms = icmsMode === 'XML' && canImportCteIcms(cte) ? cte.icms : undefined;
  if (icmsMode === 'XML' && !importedIcms) {
    throw new Error('O grupo de ICMS do XML não permite copiar base, alíquota, valor e CST em conjunto.');
  }
  const baseIcms = formatFloatSped(importedIcms?.base ?? 0);
  const rateIcms = formatFloatSped(importedIcms?.rate ?? 0);
  const valueIcms = formatFloatSped(importedIcms?.tax ?? 0);
  const cstIcms = importedIcms?.cst.padStart(3, '0') ?? '090';

  const newLines = [...lines];
  let nextId = lines.reduce((max, line) => Math.max(max, line.id), 0) + 1;

  const carrierCnpj = normalizeCnpj(cte.emit.cnpj);
  if (!carrierCnpj) throw new Error('O CNPJ da transportadora no CT-e deve ter 14 posições válidas.');
  if (/[A-Z]/.test(accessKey + carrierCnpj) && carrierCnpj !== accessKey.slice(6, 20)) {
    throw new Error('O CNPJ da transportadora não confere com a chave de acesso do CT-e.');
  }

  const participants = lines.filter(line => line.reg === '0150');
  const usedCodes = new Map<string, number>();
  for (const participant of participants) {
    const code = participant.fields[0]?.trim() || '';
    usedCodes.set(code, (usedCodes.get(code) ?? 0) + 1);
  }
  const existing0150 = participants.find(line =>
    line.fields[0]?.trim() && usedCodes.get(line.fields[0].trim()) === 1
    && normalizeCnpj(line.fields[3] ?? '') === carrierCnpj
  );

  let finalCodPart = existing0150?.fields[0] || `TR_${carrierCnpj.slice(-8)}`;
  if (!existing0150) {
    const fullCode = `TR_${carrierCnpj}`;
    if (usedCodes.has(finalCodPart)) finalCodPart = fullCode;
    for (let suffix = 2; usedCodes.has(finalCodPart); suffix++) {
      finalCodPart = `${fullCode}_${suffix}`;
    }
    // Inserir registro 0150 antes de 0190/0200/0990
    const fields0150 = [
      finalCodPart,
      cte.emit.xNome,
      '1058', // Brasil
      carrierCnpj,
      '', // CPF
      cte.emit.ie || 'ISENTO',
      cte.emit.cMun,
      '', // SUFRAMA
      cte.emit.xLgr,
      cte.emit.nro,
      '', // COMPL
      cte.emit.xBairro,
    ];

    const insertIdx = newLines.findIndex(l => ['0190', '0200', '0990', 'C001'].includes(l.reg));
    const targetIdx = insertIdx !== -1 ? insertIdx : newLines.length;

    const new0150: SpedLine = {
      id: nextId++,
      lineNumber: targetIdx + 1,
      reg: '0150',
      fields: fields0150,
      raw: `|0150|${fields0150.join('|')}|`,
    };
    newLines.splice(targetIdx, 0, new0150);
  }

  // 2. Localizar Bloco D (D001 / D990)
  const d001Idx = newLines.findIndex(l => l.reg === 'D001');

  // Mapeia CFOP de frete para entrada correspondente se vier com 5xxx/6xxx
  let cfopD190 = cte.cfop;
  if (cfopD190.startsWith('5')) {
    cfopD190 = '1' + cfopD190.substring(1);
  } else if (cfopD190.startsWith('6')) {
    cfopD190 = '2' + cfopD190.substring(1);
  }

  // Campos D100:
  // IND_OPER: '0' (Entrada)
  // IND_EMIT: '1' (Terceiros)
  // COD_PART: finalCodPart
  // COD_MOD: '57' (CT-e)
  // COD_SIT: '00' (Regular)
  // SER: cte.serie
  // SUB: ''
  // NUM_DOC: cte.nCT
  // CHV_CTE: cte.chvCte
  // DT_DOC: dtDoc
  // DT_A_P: dtAp
  // TP_CT_E: '0' (Normal)
  // CHV_CTE_REF: ''
  // VL_DOC: formatFloatSped(cte.vPrest)
  // VL_DESC: '0,00'
  // IND_FRT: '1'
  // VL_SERV: formatFloatSped(cte.vPrest)
  // VL_BC_ICMS e VL_ICMS seguem a opção confirmada na importação.
  // VL_NT: '0,00'
  // COD_INF: ''
  // COD_CTA: ''
  // COD_MUN_ORIG: cte.cMunIni
  // COD_MUN_DEST: cte.cMunFim
  const fieldsD100 = [
    '0',
    '1',
    finalCodPart,
    '57',
    '00',
    cte.serie,
    '',
    cte.nCT,
    accessKey,
    dtDoc,
    dtAp,
    cte.tpCTe,
    '',
    formatFloatSped(cte.vPrest),
    '0,00',
    '1',
    formatFloatSped(cte.vPrest),
    baseIcms,
    valueIcms,
    '0,00',
    '',
    '',
    cte.cMunIni,
    cte.cMunFim,
  ];

  const d100Id = nextId++;
  const newD100: SpedLine = {
    id: d100Id,
    lineNumber: 0,
    reg: 'D100',
    fields: fieldsD100,
    raw: `|D100|${fieldsD100.join('|')}|`,
    parentDoc: cte.nCT,
  };

  // Campos D190:
  // CST_ICMS, ALIQ_ICMS, VL_BC_ICMS e VL_ICMS seguem a opção confirmada.
  // CFOP: cfopD190
  // VL_OPR: formatFloatSped(cte.vPrest)
  // VL_RED_BC: '0,00'
  // COD_OBS: ''
  const fieldsD190 = [cstIcms, cfopD190, rateIcms, formatFloatSped(cte.vPrest), baseIcms, valueIcms, '0,00', ''];
  const newD190: SpedLine = {
    id: nextId++,
    lineNumber: 0,
    reg: 'D190',
    fields: fieldsD190,
    raw: `|D190|${fieldsD190.join('|')}|`,
    parentId: d100Id,
    parentDoc: cte.nCT,
  };

  // Se Bloco D existe, insere antes de D990
  if (d001Idx !== -1) {
    // Altera D001 para indMov = '0' (com dados)
    newLines[d001Idx] = {
      ...newLines[d001Idx],
      fields: ['0'],
      raw: '|D001|0|',
    };

    const d990Idx = newLines.findIndex(l => l.reg === 'D990');
    const targetDIdx = d990Idx !== -1 ? d990Idx : d001Idx + 1;
    newLines.splice(targetDIdx, 0, newD100, newD190);
  } else {
    // Inserir Bloco D antes de E001 ou 9001
    const e001Idx = newLines.findIndex(l => ['E001', 'H001', '9001'].includes(l.reg));
    const targetIdx = e001Idx !== -1 ? e001Idx : newLines.length;

    const newD001: SpedLine = {
      id: nextId++,
      lineNumber: 0,
      reg: 'D001',
      fields: ['0'],
      raw: '|D001|0|',
    };
    const newD990: SpedLine = {
      id: nextId++,
      lineNumber: 0,
      reg: 'D990',
      fields: ['4'],
      raw: '|D990|4|',
    };
    newLines.splice(targetIdx, 0, newD001, newD100, newD190, newD990);
  }

  // Renumera lineNumber
  const updatedLines = newLines.map((l, index) => ({
    ...l,
    lineNumber: index + 1,
  }));

  const changesIcms = (importedIcms?.tax ?? 0) > 0;
  const assessmentNotice = changesIcms ? getCteIcmsAssessmentNotice(updatedLines) : undefined;
  const syncAssessment = changesIcms && !assessmentNotice;
  return {
    updatedLines: syncAssessment ? syncE110WithAnaliticos(updatedLines) : updatedLines,
    message: `CT-e #${cte.nCT} integrado ao Bloco D (D100/D190).`
      + (syncAssessment ? ' Apuração de ICMS atualizada no E110.' : assessmentNotice ? ' ' + assessmentNotice : ''),
  };
}
