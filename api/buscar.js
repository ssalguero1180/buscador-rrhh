import { createClient } from '@supabase/supabase-js';

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const SERPER_API_KEY = process.env.SERPER_API_KEY;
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

// Timeout reducido a 1.5s para no superar los 10s de Vercel
async function extraerEmailsDeUrl(url) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);

    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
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

  if (!SERPER_API_KEY) {
    return res.status(500).json({ error: 'Falta la variable SERPER_API_KEY en Vercel' });
  }

  try {
    // 1. Verificar caché existente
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

    // 2. Consulta limpia en texto plano a Serper API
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

    if (!serperRes.ok || serperData.message) {
      return res.status(500).json({ error: serperData.message || 'Error al conectar con Serper API' });
    }

    const items = serperData.organic || [];
    const nuevasEmpresas = [];

    // 3. Procesar solo los primeros 4 resultados para responder rápido
    await Promise.all(
      items.slice(0, 4).map(async (item) => {
        const emailsEnSnippet = (item.snippet || '').match(EMAIL_REGEX) || [];
        const emailsEnWeb = await extraerEmailsDeUrl(item.link);
        const todosLosEmails = [...new Set([...emailsEnSnippet, ...emailsEnWeb].map(e => e.toLowerCase()))]
          .filter(e => !DOMINIOS_IGNORADOS.some(dom => e.endsWith(dom)));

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

    // 4. Guardar resultados en Supabase si se encontraron datos
    if (nuevasEmpresas.length > 0) {
      await supabaseAdmin
        .from('empresas')
        .upsert(nuevasEmpresas, { onConflict: 'nombre,email_rrhh,ciudad', ignoreDuplicates: true });
    }

    // 5. Actualizar registro en caché
    await supabaseAdmin
      .from('busquedas_cache')
      .upsert(
        { industria, provincia, ciudad, resultados_count: nuevasEmpresas.length, updated_at: new Date().toISOString() },
        { onConflict: 'industria,provincia,ciudad' }
      );

    // 6. Retornar empresas encontradas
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
    return res.status(500).json({ error: `Error interno: ${err.message}` });
  }
}
```[cite: 2]

---

### Pasos finales para aplicar el cambio

<Steps>
  <Step subtitle="Código" title="Guardar el nuevo api/buscar.js">
    Sustituye el contenido completo del archivo `api/buscar.js` en tu proyecto por el código anterior y sube los cambios (git push).
    *Verification:* Asegúrate de guardar el archivo antes de hacer el despliegue.
  </Step>
  <Step subtitle="Vercel" title="Hacer Redeploy">
    Ve a la pestaña **Deployments** de tu proyecto en Vercel, haz clic en los tres puntos del último despliegue y selecciona **Redeploy**.
    *Verification:* El nuevo despliegue incluirá los tiempos de ejecución optimizados.
  </Step>
</Steps>

<ElicitationsGroup message="Si continúas experimentando inconvenientes tras el despliegue:">
  <Elicitation label="Ver logs de Vercel" query="¿Cómo abro y reviso los Runtime Logs en Vercel para ver los errores del backend en tiempo real?"/>
</ElicitationsGroup>
