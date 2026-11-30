import { createClient } from '@supabase/supabase-js';

// En Vercel configurarás estas variables de entorno
const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Tu clave de Serper.dev en las variables de entorno de Vercel
const SERPER_API_KEY = process.env.SERPER_API_KEY;

// Expresión regular para capturar correos electrónicos
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

// Filtrar correos basura (imágenes, ejemplos, plataformas)
const DOMINIOS_IGNORADOS = ['example.com', 'sentry.io', 'wixpress.com', 'w3.org', 'schema.org', 'google.com', 'facebook.com', 'instagram.com'];

function clasificarConfianza(email) {
  const lower = email.toLowerCase();
  if (/(rrhh|recursoshumanos|seleccion|talento|cv|empleo|empleos|capitalhumano)@/.test(lower)) {
    return 'alta';
  }
  if (/(contacto|info|administracion|recepcion|consultas)@/.test(lower)) {
    return 'media';
  }
  return 'baja';
}

async function extraerEmailsDeUrl(url) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500); // Máx 4.5s por web para no colgar la función

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BuscadorLaboralBot/1.0)' }
    });
    clearTimeout(timeout);

    if (!res.ok) return [];
    const html = await res.text();
    const encontrados = html.match(EMAIL_REGEX) || [];

    return [...new Set(encontrados)]
      .map(e => e.toLowerCase())
      .filter(e => !DOMINIOS_IGNORADOS.some(dom => e.endsWith(dom)))
      .filter(e => !/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/.test(e));
  } catch {
    return [];
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  const { industria, provincia, ciudad, forzarRefresco = false } = req.body;

  if (!industria || !provincia || !ciudad) {
    return res.status(400).json({ error: 'Faltan parámetros de búsqueda' });
  }

  try {
    // 1. Revisar si ya buscamos esto en los últimos 30 días (Caché compartido)
    if (!forzarRefresco) {
      const hace30Dias = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const { data: cache } = await supabaseAdmin
        .from('busquedas_cache')
        .select('*')
        .eq('industria', industria)
        .eq('provincia', provincia)
        .eq('ciudad', ciudad)
        .gte('updated_at', hace30Dias)
        .single();

      if (cache) {
        const { data: empresasCacheadas } = await supabaseAdmin
          .from('empresas')
          .select('*')
          .eq('industria', industria)
          .eq('provincia', provincia)
          .ilike('ciudad', `%${ciudad}%`);

        return res.status(200).json({ fuente: 'cache', empresas: empresasCacheadas || [] });
      }
    }

    // 2. Consulta de TEXTO PLANO limpia para el plan GRATUITO de Serper.dev
    const query = `${ciudad} ${provincia} ${industria} rrhh recursos humanos contacto email`;

    const serperRes = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      headers: {
        'X-API-KEY': SERPER_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ q: query })
    });

    const serperData = await serperRes.json();

    if (serperData.message) {
      return res.status(500).json({ error: serperData.message });
    }

    // Serper devuelve los resultados orgánicos dentro de 'organic'
    const items = serperData.organic || [];
    const nuevasEmpresas = [];

    // 3. Extraer emails del fragmento de Serper y visitando la web en paralelo
    await Promise.all(
      items.map(async (item) => {
        const emailsEnSnippet = (item.snippet || '').match(EMAIL_REGEX) || [];
        const emailsEnWeb = await extraerEmailsDeUrl(item.link);
        const todosLosEmails = [...new Set([...emailsEnSnippet, ...emailsEnWeb].map(e => e.toLowerCase()))]
          .filter(e => !DOMINIOS_IGNORADOS.some(dom => e.endsWith(dom)));

        // Limpiar título de la empresa
        const nombreLimpio = item.title.split('|')[0].split('-')[0].trim().slice(0, 80);

        for (const email of todosLosEmails) {
          nuevasEmpresas.push({
            nombre: nombreLimpio || new URL(item.link).hostname,
            industria,
            provincia,
            ciudad,
            sitio_web: item.link,
            email_rrhh: email,
            nivel_confianza: clasificarConfianza(email)
          });
        }
      })
    );

    // 4. Guardar resultados en Supabase (ignorando duplicados)
    if (nuevasEmpresas.length > 0) {
      await supabaseAdmin
        .from('empresas')
        .upsert(nuevasEmpresas, { onConflict: 'nombre,email_rrhh,ciudad', ignoreDuplicates: true });
    }

    // 5. Actualizar caché de búsqueda
    await supabaseAdmin
      .from('busquedas_cache')
      .upsert(
        { industria, provincia, ciudad, resultados_count: nuevasEmpresas.length, updated_at: new Date().toISOString() },
        { onConflict: 'industria,provincia,ciudad' }
      );

    // 6. Devolver lista ordenada por mayor confianza primero
    const { data: resultadoFinal } = await supabaseAdmin
      .from('empresas')
      .select('*')
      .eq('industria', industria)
      .eq('provincia', provincia)
      .ilike('ciudad', `%${ciudad}%`)
      .order('nivel_confianza', { ascending: true });

    return res.status(200).json({ fuente: 'web', empresas: resultadoFinal || [] });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Error interno al buscar empresas' });
  }
}
```[cite: 2]

---

### Último paso obligatorio en Vercel
1. Ve al panel de **Vercel** > Tu Proyecto > **Settings** > **Environment Variables**.
2. Añade la clave `SERPER_API_KEY` pegando tu API Key obtenida de Serper.dev.
3. Despliega de nuevo tu proyecto (*Redeploy*).
