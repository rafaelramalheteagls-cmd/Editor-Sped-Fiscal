/**
 * Parser de XML de Conhecimento de Transporte Eletrônico (CT-e)
 * e integrador nos registros do Bloco D do SPED Fiscal.
 */

import { CteAuthorization, CteData, CteIcmsMode, SpedLine } from '../types';
import { formatFloatSped } from './spedParser';
import { getPvaRecords, SPED_DESCENDANTS } from './pvaCatalog';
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

const CTE_NS = 'http://www.portalfiscal.inf.br/cte';

function child(parent: Element | undefined, name: string): Element | undefined {
  const matches = Array.from(parent?.children ?? [])
    .filter(element => element.namespaceURI === CTE_NS && element.localName === name);
  if (matches.length > 1) throw new Error(`XML ambíguo: o elemento ${name} aparece mais de uma vez em ${parent?.localName}.`);
  return matches[0];
}
function requiredChild(parent: Element, name: string): Element {
  const found = child(parent, name);
  if (!found) throw new Error(`XML processado incompleto: falta ${name} em ${parent.localName}.`);
  return found;
}
function getTagValue(tag: string, context?: Element): string {
  const element = child(context, tag);
  if (element?.childElementCount) throw new Error(`XML inválido: o campo ${tag} não é um valor simples.`);
  return element?.textContent?.trim() ?? '';
}

// MOC CT-e 4.00 §§4.2.3, 4.5.6 e 7.5. Somente coerência local dos campos.
function assertLocalAuthorization(key: string, auth?: CteAuthorization) {
  if (!auth) throw new Error('Para importar, é obrigatório o XML processado com protocolo de autorização.');
  if (auth.documentEnvironment === '2' || auth.protocolEnvironment === '2') {
    throw new Error('CT-e ou protocolo de homologação (tpAmb=2): não pode ser integrado como documento fiscal.');
  }
  if (auth.documentEnvironment !== '1' || auth.protocolEnvironment !== '1') {
    throw new Error('O CT-e e o protocolo devem indicar ambiente de produção (tpAmb=1).');
  }
  if (auth.status !== '100') throw new Error(`O protocolo não indica autorização de uso do CT-e (cStat=${auth.status || 'ausente'}; esperado 100).`);
  if (auth.protocolKey !== key) throw new Error('A chave de acesso do protocolo (chCTe) não confere com a chave do CT-e.');
  if (!/^\d{15}$/.test(auth.protocolNumber) || /^0+$/.test(auth.protocolNumber)) {
    throw new Error('O número de protocolo de autorização (nProt) está ausente ou inválido.');
  }
}

function carrierForKey(key: string, rawCnpj: string): string {
  const cnpj = normalizeCnpj(rawCnpj);
  if (!cnpj) throw new Error('O CNPJ da transportadora no CT-e deve ter 14 posições válidas.');
  if (cnpj !== key.slice(6, 20)) throw new Error('O CNPJ da transportadora não confere com a chave de acesso do CT-e.');
  return cnpj;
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

  const root = xmlDoc.documentElement;
  if (root.localName !== 'cteProc' || root.namespaceURI !== CTE_NS) {
    throw new Error('Selecione o XML processado do CT-e (cteProc), com o protocolo de autorização. XML avulso, consulta ou evento não pode ser integrado.');
  }
  const document = requiredChild(root, 'CTe');
  const protocol = requiredChild(root, 'protCTe');
  if (root.children.length !== 2) throw new Error('O XML processado deve conter apenas um CT-e e seu protocolo; não integre lotes ou eventos como CT-e normal.');
  const infCte = requiredChild(document, 'infCte');
  const infProt = requiredChild(protocol, 'infProt');
  const version = root.getAttribute('versao');
  if (!version || version !== infCte.getAttribute('versao') || version !== protocol.getAttribute('versao')) {
    throw new Error('As versões do CT-e, do XML processado e do protocolo estão ausentes ou não conferem.');
  }
  const id = infCte.getAttribute('Id') ?? '';
  if (!id.startsWith('CTe')) throw new Error('O identificador infCte.Id deve conter CTe seguido da chave de acesso.');
  const chvCte = id.slice(3);
  const ide = requiredChild(infCte, 'ide');
  const tpCTe = getTagValue('tpCTe', ide);
  assertSupportedCte(chvCte, tpCTe, getTagValue('mod', ide));
  const authorization = {
    documentEnvironment: getTagValue('tpAmb', ide),
    protocolEnvironment: getTagValue('tpAmb', infProt),
    status: getTagValue('cStat', infProt),
    protocolKey: getTagValue('chCTe', infProt),
    protocolNumber: getTagValue('nProt', infProt),
  };
  assertLocalAuthorization(chvCte, authorization);
  // MOC CT-e 4.00 §4.2.3 PR04: Id é facultativo; com assinatura do
  // protocolo, o prefixo é ID. Sem assinatura, alguns autorizadores preenchem
  // CTe + nProt. Aceite somente identificadores que correspondam ao nProt.
  // A presença de Signature não autentica a assinatura digital.
  const protocolId = infProt.getAttribute('Id');
  const protocolHasSignature = protocol.getElementsByTagNameNS('http://www.w3.org/2000/09/xmldsig#', 'Signature').length > 0;
  const officialId = 'ID' + authorization.protocolNumber;
  const compatibleUnsignedId = 'CTe' + authorization.protocolNumber;
  if (protocolHasSignature ? protocolId !== officialId
    : protocolId !== null && protocolId !== officialId && protocolId !== compatibleUnsignedId) {
    throw new Error('O identificador infProt.Id não confere com o número de protocolo (nProt) ou com a estrutura de assinatura do protocolo.');
  }
  if (!getTagValue('verAplic', infProt) || !getTagValue('dhRecbto', infProt) || !getTagValue('xMotivo', infProt)) {
    throw new Error('Protocolo incompleto: confira a identificação da aplicação, a data de processamento e o motivo (verAplic, dhRecbto e xMotivo).');
  }
  const taxIdOf = (element?: Element) => getTagValue('CNPJ', element) || getTagValue('CPF', element);
  const emit = requiredChild(infCte, 'emit');
  const emitCnpj = carrierForKey(chvCte, getTagValue('CNPJ', emit));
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

  const icmsXml = child(child(infCte, 'imp'), 'ICMS');
  const groups = Array.from(icmsXml?.children ?? []);
  const group = groups.length === 1 && groups[0].namespaceURI === CTE_NS ? groups[0] : undefined;
  const icmsField = (name: string): string =>
    getTagValue(name, group);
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
    demonstration: getTagValue('verAplic', infProt) === 'EDITOR_SPED_EXEMPLO',
    authorization,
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
  targetIsExample = false,
): { updatedLines: SpedLine[]; message: string } {
  if (cte.demonstration && !targetIsExample) {
    throw new Error('O CT-e fictício só pode ser integrado ao SPED de exemplo carregado pelo próprio editor.');
  }
  const accessKey = cte.chvCte.trim();
  assertSupportedCte(accessKey, cte.tpCTe);
  assertLocalAuthorization(accessKey, cte.authorization);
  const carrierCnpj = carrierForKey(accessKey, cte.emit.cnpj);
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
    // Não separar 0150/0175 nem colocar o cadastro depois de outras famílias do bloco 0.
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

    const catalog = getPvaRecords('020')!; // A ordem de registros é comum ao 020 e ao 021.
    const order0150 = catalog.get('0150')!.order;
    const insertIdx = newLines.findIndex(l => !l.reg.startsWith('0')
      || ((catalog.get(l.reg)?.order ?? -1) > order0150 && !SPED_DESCENDANTS.get('0150')!.has(l.reg)));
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

  // Um bloco incompleto/fragmentado não tem fronteira segura para a nova família.
  const dRows = newLines.filter(line => line.reg.startsWith('D'));
  const dEndIdx = newLines.findIndex(line => line.reg === 'D990');
  if (dRows.length && (dRows[0].reg !== 'D001' || dRows[dRows.length - 1].reg !== 'D990'
    || dRows.length !== dEndIdx - d001Idx + 1
    || dRows.slice(1, -1).some(line => line.reg === 'D001' || line.reg === 'D990'))) {
    throw new Error('Bloco D incompleto ou dividido. Confira a abertura D001 e o encerramento D990 antes de integrar.');
  }

  if (d001Idx !== -1) {
    // Altera D001 para indMov = '0' (com dados)
    newLines[d001Idx] = {
      ...newLines[d001Idx],
      fields: ['0'],
      raw: '|D001|0|',
    };

    // Insere após todos os D100 existentes, inclusive seus netos D197 etc.,
    // mas antes da primeira família seguinte (D300, D350, D400, D500...).
    const descendants = SPED_DESCENDANTS.get('D100')!;
    const catalog = getPvaRecords('020')!;
    let targetDIdx = dEndIdx;
    let seenD100 = false;
    for (let i = d001Idx + 1; i < dEndIdx; i++) {
      const reg = newLines[i].reg;
      if (!catalog.has(reg)) throw new Error(`Registro ${reg} desconhecido: não foi possível confirmar a ordem do bloco D.`);
      if (reg === 'D100' || descendants.has(reg)) {
        if (i > targetDIdx || (reg !== 'D100' && !seenD100)) {
          throw new Error('Família D100 fora de ordem ou sem registro pai. Confira o bloco D antes de integrar.');
        }
        seenD100 = true;
      } else if (targetDIdx === dEndIdx) {
        if (catalog.get(reg)?.parent !== 'D001') throw new Error(`Registro ${reg} sem documento pai no bloco D.`);
        targetDIdx = i;
      }
    }
    newLines.splice(targetDIdx, 0, newD100, newD190);
  } else {
    // Se não existir bloco D, insere antes dos blocos E, G, H, K, 1 ou 9.
    const e001Idx = newLines.findIndex(l => /^[EGHK19]/.test(l.reg));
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
