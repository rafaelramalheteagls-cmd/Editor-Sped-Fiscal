import ibge from './data/ibge-municipios-2025.json';

const UF_BY_PREFIX = {
  '11': 'RO', '12': 'AC', '13': 'AM', '14': 'RR', '15': 'PA', '16': 'AP', '17': 'TO',
  '21': 'MA', '22': 'PI', '23': 'CE', '24': 'RN', '25': 'PB', '26': 'PE', '27': 'AL',
  '28': 'SE', '29': 'BA', '31': 'MG', '32': 'ES', '33': 'RJ', '35': 'SP', '41': 'PR',
  '42': 'SC', '43': 'RS', '50': 'MS', '51': 'MT', '52': 'GO', '53': 'DF',
} as Record<string, string>;
const knownUf = new Set(Object.values(UF_BY_PREFIX));

interface Municipality { code: string; name: string; uf: string }
const byCode = new Map<string, Municipality>();
const byName = new Map<string, Municipality[]>();

function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/[–—]/g, '-').replace(/[‘’]/g, "'").trim();
}
function cityKey(value: string): string {
  return fold(value).replace(/[-']/g, ' ').replace(/\s+/g, ' ');
}

for (const row of ibge.municipalities.split('\n')) {
  const [code, name] = row.split('|');
  const city = { code, name, uf: UF_BY_PREFIX[code.slice(0, 2)] };
  byCode.set(code, city);
  const key = cityKey(name);
  const others = byName.get(key);
  if (others) others.push(city);
  else byName.set(key, [city]);
}
export function getIbgeMunicipality(code: string): Municipality | undefined {
  return byCode.get(code);
}

export function findIbgeMunicipality(name: string, uf: string): Municipality | undefined {
  const choices = (byName.get(cityKey(name)) ?? []).filter(city => city.uf === uf);
  return choices.length === 1 ? choices[0] : undefined;
}

type AddressCity = { status: 'absent' | 'unresolved' } | { status: 'matched'; city: Municipality };

function splitAddress(value: string): string[] {
  return fold(value).split(/[,;\r\n]+|\s+-\s+(?=(?:CIDADE|MUNICIPIO|UF)\s*[:=])/)
    .map(part => part.trim().replace(/(?:^|\s+)(?:CEP\s*[:=]?\s*)?\d{5}-?\d{3}\s*$/, '').trim()).filter(Boolean);
}

function splitCityAndUF(value: string): { name: string; uf: string } | undefined {
  const pair = value.match(/^(.+?)(?:\s*[-/]\s*|\s+)([A-Z]{2})$/);
  return pair && knownUf.has(pair[2]) ? { name: pair[1].trim(), uf: pair[2] } : undefined;
}

/** 0150: END, COMPL e BAIRRO. Bairro só participa se trouxer um rótulo explícito. */
export function municipalityFrom0150Address(end: string, complement: string, district: string): AddressCity {
  const endParts = splitAddress(end);
  const complementParts = splitAddress(complement);
  const districtParts = splitAddress(district);
  const labeled: Array<{ name: string; uf?: string }> = [];
  const ufHints = new Set<string>();
  for (const part of [...endParts, ...complementParts, ...districtParts]) {
    const uf = part.match(/^UF\s*[:=]\s*([A-Z]{2})$/);
    if (uf) {
      if (!knownUf.has(uf[1])) return { status: 'unresolved' };
      ufHints.add(uf[1]);
      continue;
    }
    const city = part.match(/^(?:CIDADE|MUNICIPIO)\s*[:=]\s*(.*)$/);
    if (!city) continue;
    const cityAndUf = city[1].match(/^(.+?)\s+UF\s*[:=]\s*([A-Z]{2})$/);
    if (cityAndUf) {
      if (!knownUf.has(cityAndUf[2])) return { status: 'unresolved' };
      labeled.push({ name: cityAndUf[1], uf: cityAndUf[2] });
    } else {
      labeled.push(splitCityAndUF(city[1]) ?? { name: city[1] });
    }
  }
  if (ufHints.size > 1) return { status: 'unresolved' };

  // Um fragmento sem rótulo só vale no final de END/COMPL, com município e UF juntos.
  const pairs = [endParts, complementParts].flatMap(parts => {
    const last = parts[parts.length - 1];
    if (!last || /^(?:CIDADE|MUNICIPIO|UF)\s*[:=]/.test(last)) return [];
    const prior = parts[parts.length - 2];
    if (knownUf.has(last) && prior && /^[A-Z '’-]+$/.test(prior)) {
      return [{ name: prior, uf: last }];
    }
    const pair = splitCityAndUF(last);
    if (!pair) return [];
    // Alguns ERP separam logradouro, bairro e município com " - ".
    // Só considera o último fragmento e nunca busca nomes no início do logradouro.
    return [{ ...pair, name: pair.name.split(/\s+-\s+/).pop() ?? pair.name }];
  });
  const candidates = [...labeled, ...pairs];
  if (!candidates.length) return { status: 'absent' };

  // Duas fontes só reforçam a indicação se chegarem ao mesmo código.
  // Um nome explicitamente rotulado pode usar a única UF indicada por outra fonte.
  const allUfs = new Set([...ufHints, ...candidates.flatMap(c => c.uf ? [c.uf] : [])]);
  if (allUfs.size > 1) return { status: 'unresolved' };
  const [uf] = allUfs;
  const matches = new Map<string, Municipality>();
  for (const candidate of candidates) {
    const possible = (byName.get(cityKey(candidate.name)) ?? []).filter(city => !uf || city.uf === uf);
    if (possible.length !== 1) return { status: 'unresolved' };
    matches.set(possible[0].code, possible[0]);
  }
  return matches.size === 1 ? { status: 'matched', city: [...matches.values()][0] } : { status: 'unresolved' };
}
