/**
 * Gera src/lib/pvaLayout.json, a versão enxuta do catálogo do PVA usada pelo validador de leiaute.
 *
 * O catálogo completo (2 MB) foi extraído do PVA 2.1.1, leiaute 020, e está no histórico do Git:
 *   git show a76c538:public/assets/aistudio/pva-catalog-ato020_estrutura001_v2_927920c5.json > catalogo.json
 *   node scripts/gerar-leiaute-pva.mjs catalogo.json
 */
import { readFile, writeFile } from 'node:fs/promises';

const [catalogPath] = process.argv.slice(2);
if (!catalogPath) {
  console.error('Uso: node scripts/gerar-leiaute-pva.mjs <catalogo-pva.json>');
  process.exit(1);
}

const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
const codes = value => [].concat(value ?? []).map(item => String(item.codigo));

// Validadores de campo que o motor sabe aplicar sem consultar outras tabelas.
const FIELD_RULES = new Set([
  'REGRA_MAIOR_ZERO',
  'REGRA_MAIOR_IGUAL_ZERO',
  'REGRA_DATA_MINIMA_DOC_FISCAL',
  'REGRA_DATA_MENOR_IGUAL_DT_FIN_0000',
  'REGRA_DIGITO_CNPJ',
  'REGRA_DIGITO_CPF',
]);

const records = catalog.leiaute.registros.map((record, order) => ({
  id: record.id,
  label: record.rotulo,
  order,
  level: record.nivel,
  parent: record.pai ?? null,
  // 0 = uma ocorrência no arquivo, 1 = no máximo uma por registro pai, 2 = várias.
  occurrence: record.ocorrencia,
  required: record.obrigatorio,
  key: [].concat(Array.isArray(record.chave) || typeof record.chave === 'string' ? record.chave : []),
  // Obrigatoriedade que muda conforme o documento (cancelado, NFC-e etc.): o motor não exige campos vazios.
  conditional: record.modificadoresObrigatoriedade.length > 0,
  fields: record.campos.slice(1).map(field => {
    const valid = field.valoresValidos;
    const out = {
      id: field.id,
      label: field.rotulo,
      type: field.tipo || 'C',
      size: field.tamanho ?? undefined,
      exact: field.tamanho ? field.tamanhoVariavel === true : undefined,
      decimals: field.casasDecimais ?? undefined,
      required: field.obrigatorio ? true : field.obrigatorioEntrada ? 'entrada' : field.obrigatorioSaida ? 'saida' : undefined,
    };
    if (valid?.datasource) {
      out.source = valid.datasource;
      if (valid.outros?.codigos) out.values = String(valid.outros.codigos).split(',');
    } else if (valid?.valores) {
      out.values = codes(valid.valores);
    }
    const rules = (field.validadores ?? []).map(rule => rule.id).filter(id => FIELD_RULES.has(id));
    if (rules.length) out.rules = rules;
    return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined));
  }),
}));

const layout = {
  source: `PVA ${catalog.pva.versao}, ${catalog.leiaute.chave}`,
  versions: catalog.pva.codVer,
  records,
};
await writeFile(new URL('../src/lib/pvaLayout.json', import.meta.url), JSON.stringify(layout) + '\n');
console.log(`${records.length} registros, ${records.reduce((sum, r) => sum + r.fields.length, 0)} campos.`);
