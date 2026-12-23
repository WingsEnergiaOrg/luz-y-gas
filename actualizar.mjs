// Descarga los datos de la pantalla y escribe web/data.json y web/noticias.json.
// Precios de fuentes oficiales, sin clave: REE (apidatos), OMIE y MIBGAS.
// Uso: node actualizar.mjs
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'

const raiz = import.meta.dirname
const salida = path.join(raiz, 'web', 'data.json')
const previo = fs.existsSync(salida) ? JSON.parse(fs.readFileSync(salida, 'utf8')) : null
const avisos = []

const madrid = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' })
const hoy = madrid.format(new Date())
const suma = (dia, n) => { const d = new Date(dia + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const media = v => v.reduce((a, b) => a + b, 0) / v.length
const r = (n, d = 2) => Number(n.toFixed(d))

async function pide(url, tipo = 'json') {
  let fallo
  for (let i = 0; i < 3; i++) {
    try {
      const x = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(60000) })
      if (!x.ok) throw Object.assign(new Error(`${x.status} ${url}`), { status: x.status })
      return tipo === 'json' ? await x.json() : tipo === 'texto' ? await x.text() : Buffer.from(await x.arrayBuffer())
    } catch (e) { fallo = e; if ([400, 404, 502].includes(e.status)) break; await new Promise(k => setTimeout(k, 1500 * (i + 1))) }
  }
  throw fallo
}
async function intenta(nombre, f, reserva) {
  try { return await f() } catch (e) { avisos.push(`${nombre}: ${e.message}`); return reserva }
}

// ---- Luz: precio horario de REE por meses (el límite de la API es de 744 horas)
async function mesRee(desde, hasta) {
  const d = await pide(`https://apidatos.ree.es/es/datos/mercados/precios-mercados-tiempo-real?start_date=${desde}T00:00&end_date=${hasta}T23:59&time_trunc=hour`)
  const lee = id => {
    const horas = new Map()
    for (const v of d.included?.find(s => s.type === id || s.attributes.title === id)?.attributes.values ?? []) {
      const h = v.datetime.slice(0, 13) + v.datetime.slice(-6)
      if (!horas.has(h)) horas.set(h, [])
      horas.get(h).push(v.value)
    }
    return [...horas].map(([h, v]) => [h.slice(0, 10), Number(h.slice(11, 13)), media(v)])
  }
  return { pvpc: lee('PVPC'), pool: lee('Precio mercado spot') }
}

const diario = new Map((previo?.diario ?? []).map(x => [x[0], x]))
// Se parte de las horas ya conocidas: si una fuente falla un rato, no se pierde lo publicado.
const horas = Object.fromEntries(Object.entries(previo?.horas ?? {}).filter(([d]) => d >= suma(hoy, -1)))
const primero = suma(hoy, -400).slice(0, 8) + '01'
for (let m = primero; m <= suma(hoy, 1);) {
  const fin = suma(suma(m.slice(0, 8) + '28', 4).slice(0, 8) + '01', -1)
  const completo = Array.from({ length: Number(fin.slice(8)) }, (_, i) => m.slice(0, 8) + String(i + 1).padStart(2, '0')).every(x => diario.get(x)?.[1] != null && diario.get(x)?.[2] != null)
  if (!completo || fin >= suma(hoy, -3)) {
    const hasta = fin > suma(hoy, 1) ? suma(hoy, 1) : fin
    const x = await intenta(`REE ${m.slice(0, 7)}`, () => mesRee(m, hasta), null)
    if (x) {
      const porDia = {}
      for (const k of ['pool', 'pvpc']) for (const [d, h, v] of x[k]) ((porDia[d] ??= { pool: [], pvpc: [] })[k]).push([h, r(v)])
      for (const [d, v] of Object.entries(porDia)) {
        // Un día con menos de 23 horas está a medio publicar: no se usa su media.
        const mm = k => v[k].length >= 23 ? r(media(v[k].map(y => y[1]))) : null
        diario.set(d, [d, mm('pool'), mm('pvpc')])
        if (d >= suma(hoy, -1)) horas[d] = v
      }
    }
  }
  m = suma(fin, 1)
}

// ---- Mañana: OMIE publica hacia las 13:30, antes que REE
const manana = suma(hoy, 1)
if (!(diario.get(manana)?.[1])) await intenta('OMIE mañana (sale hacia las 13:30)', async () => {
  const t = await pide(`https://www.omie.es/es/file-download?parents=marginalpdbc&filename=marginalpdbc_${manana.replaceAll('-', '')}.1`, 'texto')
  const v = t.split('\n').filter(l => /^\d{4};/.test(l)).map(l => Number(l.split(';')[4]))
  if (v.length < 23) throw new Error('sin publicar')
  const paso = v.length > 30 ? 4 : 1
  const h = []
  for (let i = 0; i < v.length; i += paso) h.push([i / paso, r(media(v.slice(i, i + paso)))])
  diario.set(manana, [manana, r(media(v)), null])
  ;(horas[manana] ??= { pool: [], pvpc: [] }).pool = h
})

// ---- Gas: índice diario de MIBGAS (libro Excel anual)
function abreZip(b) {
  const o = {}; let e = b.length - 22
  while (b.readUInt32LE(e) !== 0x06054b50) e--
  let n = b.readUInt16LE(e + 10), p = b.readUInt32LE(e + 16)
  while (n--) {
    const met = b.readUInt16LE(p + 10), tam = b.readUInt32LE(p + 20), l = b.readUInt16LE(p + 28), h = b.readUInt32LE(p + 42)
    const s = h + 30 + b.readUInt16LE(h + 26) + b.readUInt16LE(h + 28)
    o[b.toString('utf8', p + 46, p + 46 + l)] = () => { const x = b.subarray(s, s + tam); return (met ? zlib.inflateRawSync(x) : x).toString('utf8') }
    p += 46 + l + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32)
  }
  return o
}
async function gasDe(anio) {
  const z = abreZip(await pide(`https://www.mibgas.es/es/file-access/MIBGAS_Data_${anio}.xlsx?path=AGNO_${anio}/XLS`, 'bytes'))
  const id = /name="MIBGAS Indexes"[^>]*r:id="([^"]+)"/.exec(z['xl/workbook.xml']())[1]
  const rel = [...z['xl/_rels/workbook.xml.rels']().matchAll(/<Relationship [^>]*>/g)].map(m => m[0]).find(t => t.includes(`Id="${id}"`))
  const hoja = z['xl/' + /Target="([^"]+)"/.exec(rel)[1]]()
  const filas = []
  for (const f of hoja.matchAll(/<row [^>]*>(.*?)<\/row>/gs)) {
    const c = Object.fromEntries([...f[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)].filter(m => !/t="s"/.test(m[2])).map(m => [m[1], Number(/<v>(.*?)<\/v>/.exec(m[3] ?? '')?.[1])]))
    if (c.A > 40000 && c.B > 0) filas.push([new Date((c.A - 25569) * 864e5).toISOString().slice(0, 10), r(c.B)])
  }
  if (!filas.length) throw new Error('sin filas')
  return filas
}
const gas = new Map(previo?.gas ?? [])
const anio = Number(hoy.slice(0, 4))
for (const a of [anio - 1, anio]) {
  if (a < anio && [...gas.keys()].filter(d => d.startsWith(String(a))).length > 300 && hoy.slice(5) > '01-10') continue
  for (const [d, v] of await intenta(`MIBGAS ${a}`, () => gasDe(a), [])) gas.set(d, v)
}

// ---- Origen de la luz: último mes, descartando los días a medio publicar
const mezcla = await intenta('REE generación', async () => {
  const d = await pide(`https://apidatos.ree.es/es/datos/generacion/estructura-generacion?start_date=${suma(hoy, -31)}T00:00&end_date=${suma(hoy, -1)}T23:59&time_trunc=day`)
  const grupo = { 'Eólica': 'Eólica', 'Nuclear': 'Nuclear', 'Ciclo combinado': 'Gas', 'Hidráulica': 'Agua', 'Solar fotovoltaica': 'Solar', 'Solar térmica': 'Solar', 'Cogeneración': 'Cogeneración' }
  const dias = {}
  for (const s of d.included) {
    if (/total/i.test(s.attributes.title)) continue
    for (const v of s.attributes.values) {
      const x = dias[v.datetime.slice(0, 10)] ??= { total: 0, renovable: 0, n: 0, g: {} }
      const k = grupo[s.attributes.title] ?? 'Otras'
      x.g[k] = (x.g[k] ?? 0) + v.value; x.total += v.value; x.n++
      if (s.attributes.type === 'Renovable') x.renovable += v.value
    }
  }
  const tot = Object.values(dias).map(x => x.total).sort((a, b) => a - b), medio = tot[Math.floor(tot.length / 2)]
  const buenos = Object.entries(dias).filter(([, x]) => x.n >= 9 && x.total > medio * 0.6).sort()
  if (!buenos.length) throw new Error('sin días completos')
  return buenos.map(([d, x]) => [d, r(x.renovable / x.total * 100, 1), Object.fromEntries(Object.entries(x.g).map(([k, v]) => [k, r(v / x.total * 100, 1)]))])
}, previo?.mezcla ?? [])

fs.writeFileSync(salida, JSON.stringify({
  generado: new Date().toISOString(),
  pantalla: createHash('sha1').update(fs.readFileSync(path.join(raiz, 'web', 'index.html'))).digest('hex').slice(0, 10),
  horas,
  diario: [...diario.values()].filter(x => x[0] >= primero).sort((a, b) => a[0] < b[0] ? -1 : 1),
  gas: [...gas].filter(x => x[0] >= primero).sort((a, b) => a[0] < b[0] ? -1 : 1),
  mezcla,
}))

// ---- Noticias, sin IA: titulares recientes útiles para un cliente, con el resumen del propio medio.
// Cada tema suma puntos en el titular; lo que nombra compañías, políticos, sucesos o bolsa se descarta entero.
const limpia = s => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/<[^>]+>/g, '').replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&quot;/g, '"').replace(/&hellip;/g, '…').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
const plano = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const TEMAS = [
  [5, /factura (de la luz|electrica|del? gas|energetica)|recibo de la luz|pvpc|bono social|tarifas? (reguladas?|electricas?|planas?|fijas?|de (la )?luz|del? gas)|cambi\w+ de (tarifa|compania|comercializadora)|mercado libre|\biva\b.*(luz|gas|electri)|peajes|consumidores/],
  [4, /autoconsumo|(placas|paneles) solares|comunidad(es)? (energeticas?|solar(es)?)|aerotermia|bombas? de calor|calefaccion|ahorr|eficiencia energetica/],
  [3, /precios?.{0,25}(luz|electricidad|gas\b)|\bla luz\b|mercado (mayorista|electrico)/],
  [2, /cnmc|(coches?|vehiculos?) electricos?|puntos? de recarga|renovables?|fotovoltaica|eolica|baterias?|demanda electrica|sistema electrico|interconexion|gas natural|hogares|pymes/],
]
const FUERA = [
  /endesa|iberdrola|naturgy|repsol|\bedp\b|total ?energies|holaluz|octopus|plenitude|\beni\b|acciona|enagas|redeia|cepsa|moeve|\bbp\b|shell|galp|engie|gana energia|\bchc\b|\bniba\b|\bneon\b|movistar|segurma|tesla|solarprofit|forestalia|greenvolt|zelestra|solaria|grenergy|orsted|siemens|vestas|audax|factor energia|fenie|lucera|visalia|aldro|imagina energia|\bedf\b|statkraft|x-elio|opdenergy|capital energy|\bignis\b|\bbyd\b|volkswagen|renault|stellantis|\bs\.?[al]\.?u?\b/,
  /\bpp\b|psoe|\bvox\b|\bsumar\b|podemos|junts|\berc\b|\bpnv\b|sanchez|feijoo|abascal|ministr|moncloa|congreso|senado|\bcortes\b|eleccion|\bpartidos?\b|oposicion|diputad|consejer[oa]|president|trump|milei|putin|gobierno (de|vasco|canario|aragones|balear)|junta de|xunta|generalitat/,
  /guardia civil|juzgad|tribunal|justicia|juez|denuncia|multa|sancion|fraude|estafa|trama|corrupcion|huelga|despid|\bere\b|muert|muere|fallec|explosion|incendio|apagon|guerra|ataque|\biran\b|rusia|ucrania|ormuz|israel/,
  /acciones|\bbolsa\b|\bibex\b|dividendo|recompra|\bopa\b|cotiza|\bbei\b|inversores|patrocinad|autoriz\w+ a |surcorean/,
  /mexico|\bchile|colombia|argentina|brasil|\bperu\b|panama|polonia|italia|francia|alemania|reino unido|\bchina\b|\bindia\b|estados unidos|\bee\.? ?uu|marruecos|portugal|africa|\basia/,
  /luz.{0,40}\b(hoy|manana|este (lunes|martes|miercoles|jueves|viernes|sabado|domingo))\b|\bhoy\b.{0,40}\bluz\b/,
]
function puntos(n) {
  const a = plano(n.titular), b = plano(n.resumen ?? '')
  if (n.titular.length > 105 || FUERA.some(x => x.test(a)) || FUERA.slice(0, 3).some(x => x.test(b))) return 0
  return TEMAS.reduce((s, [p, x]) => s + (x.test(a) ? p : 0), 0) && TEMAS.reduce((s, [p, x]) => s + (x.test(a) ? p : 0) + (x.test(b) ? .5 : 0), /espan/.test(a + b) ? 1 : 0)
}
// Solo frases enteras: en una pantalla no se deja un resumen cortado a medias.
function frase(s) { let o = ''; for (const f of s.match(/[^.]+(?:\.(?=\d)[^.]+)*\.?/g) ?? []) { if ((o + f).length > 190) break; o += f } return o.trim() }
const parecidas = (a, b) => { const p = s => new Set(plano(s).match(/[a-z0-9]{5,}/g) ?? []), x = p(a), y = p(b), n = [...x].filter(w => y.has(w)).length; return n >= Math.min(x.size, y.size) * .5 }
const rutaNoticias = path.join(raiz, 'web', 'noticias.json')
const antes = fs.existsSync(rutaNoticias) ? JSON.parse(fs.readFileSync(rutaNoticias, 'utf8')) : []
const feed = await intenta('Noticias', () => pide('https://elperiodicodelaenergia.com/feed/', 'texto'), '')
const nuevas = [...feed.matchAll(/<item>(.*?)<\/item>/gs)].map(([, it]) => {
  const c = t => limpia(new RegExp(`<${t}[^>]*>(.*?)</${t}>`, 's').exec(it)?.[1] ?? '')
  return { titular: c('title'), resumen: frase(c('description')), medio: 'El Periódico de la Energía', fecha: new Date(c('pubDate')).toISOString(), url: c('link'), seccion: [...it.matchAll(/<category[^>]*>(.*?)<\/category>/gs)].map(x => limpia(x[1])).join() }
}).filter(n => /^https:\/\//.test(n.url) && !/opini[oó]n|latam/i.test(n.seccion))
let elegidas = []
for (const n of [...antes, ...nuevas].filter(n => Date.now() - new Date(n.fecha) < 3 * 864e5).map(n => ({ ...n, p: puntos(n) })).filter(n => n.p >= 3).sort((a, b) => b.p - a.p || (a.fecha < b.fecha ? 1 : -1))) {
  if (elegidas.length < 4 && !elegidas.some(e => e.url === n.url || parecidas(e.titular, n.titular))) elegidas.push(n)
}
if (elegidas.length === 3) elegidas.pop() // Se enseñan de dos en dos.
elegidas = elegidas.map(({ titular, resumen, medio, fecha, url }) => ({ titular, resumen, medio, fecha, url }))
// Si hoy no pasa ninguna, se quedan las de antes: la pantalla retira sola las de más de cuatro días.
if (elegidas.length) fs.writeFileSync(rutaNoticias, JSON.stringify(elegidas, null, 1) + '\n')

const u = diario.get(hoy)
console.log(JSON.stringify({ hoy, mercadoHoy: u?.[1], reguladaHoy: u?.[2], manana: diario.get(manana) ?? null, gas: [...gas].sort().at(-1), origen: mezcla.at(-1)?.slice(0, 2), dias: diario.size, noticias: elegidas.map(n => n.titular), avisos }, null, 1))
// Sin el precio regulado de hoy no se publica: se queda la versión anterior.
if (!(horas[hoy]?.pvpc.length >= 23)) process.exitCode = 1
