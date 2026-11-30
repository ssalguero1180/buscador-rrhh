import { createClient } from '@supabase/supabase-js';

// Inicialización segura de Supabase
const supabaseUrl = process.env.SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabaseAdmin = (supabaseUrl && supabaseKey) ? createClient(supabaseUrl, supabaseKey) : null;

const SERPER_API_KEY = process.env.SERPER_API_KEY || '';
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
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

export default async function handler(req, res) {
  // Garantizar siempre respuesta en formato JSON
  res.setHeader('Content-Type', 'application/json');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  const { industria, provincia, ciudad, forzarRefresco = false } = req.body || {};

  if (!industria || !provincia || !ciudad) {
    return res.status(400).json({ error: 'Faltan parámetros de búsqueda' });
  }

  if (!SERPER_API_KEY) {
    return res.status(500).json({ error: 'Falta la variable SERPER_API_KEY en Vercel' });
  }

  try {
    // 1. Intentar consultar caché de Supabase (sin bloquear si falla)
    if (supabaseAdmin && !forzarRefresco) {
      try {
        const hace30Dias = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const { data: cache } = await supabaseAdmin
          .from('busquedas_cache')
          .select('*')
          .eq('industria', industria)
          .eq('provincia', provincia)
          .eq('ciudad', ciudad)
          .gte('updated_at', hace30Dias)
          .maybeSingle();

        if (cache) {
          const { data: empresasCacheadas } = await supabaseAdmin
            .from('empresas')
            .select('*')
            .eq('industria', industria)
            .eq('provincia', provincia)
            .ilike('ciudad', `%${ciudad}%`);

          if (empresasCacheadas && empresasCacheadas.length > 0) {
            return res.status(200).json({ fuente: 'cache', empresas: empresasCacheadas });
          }
        }
      } catch (cacheErr) {
        console.warn('Error al leer caché (se continúa con la búsqueda en vivo):', cacheErr);
      }
    }

    // 2. Consulta a Serper API en texto plano
    const query = `${ciudad} ${provincia} ${industria} rrhh contacto email`;

    const serperRes = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      headers: {
        'X-API-KEY': SERPER_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ q: query })
    });

    const serperData = await serperRes.json();

    if (!serperRes.ok || serperData.message) {
      return res.status(500).json({ error: serperData.message || 'Error en respuesta de Serper API' });
    }

    const items = serperData.organic || [];
    const nuevasEmpresas = [];

    // 3. Procesar resultados de los snippets directamente
    for (const item of items) {
      const textoCompleto = `${item.title || ''} ${item.snippet || ''}`;
      const emailsEncontrados = (textoCompleto.match(EMAIL_REGEX) || [])
        .map(e => e.toLowerCase())
        .filter(e => !DOMINIOS_IGNORADOS.some(dom => e.endsWith(dom)));

      const nombreLimpio = item.title ? item.title.split('|')[0].split('-')[0].trim().slice(0, 80) : '';

      for (const email of emailsEncontrados) {
        nuevasEmpresas.push({
          nombre: nombreLimpio || 'Empresa Local',
          industria,
          provincia,
          ciudad,
          sitio_web: item.link || '',
          email_rrhh: email,
          nivel_confianza: clasificarConfianza(email)
        });
      }
    }

    // 4. Intentar guardar en Supabase de fondo (sin romper la respuesta si falla)
    if (supabaseAdmin && nuevasEmpresas.length > 0) {
      try {
        await supabaseAdmin
          .from('empresas')
          .upsert(nuevasEmpresas, { onConflict: 'nombre,email_rrhh,ciudad', ignoreDuplicates: true });

        await supabaseAdmin
          .from('busquedas_cache')
          .upsert(
            { industria, provincia, ciudad, resultados_count: nuevasEmpresas.length, updated_at: new Date().toISOString() },
            { onConflict: 'industria,provincia,ciudad' }
          );
      } catch (dbSaveErr) {
        console.warn('Error al guardar en Supabase:', dbSaveErr);
      }
    }

    // 5. Retornar los resultados procesados
    return res.status(200).json({ fuente: 'web', empresas: nuevasEmpresas });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: `Error interno en el servidor: ${err.message}` });
  }
}
