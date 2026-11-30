// 1. PEGA AQUÍ TUS CREDENCIALES DE SUPABASE (CON COMILLAS)
const SUPABASE_URL = 'https://mqkmilfegstosbxhbfgr.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1xa21pbGZlZ3N0b3NieGhiZmdyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwNTA2NzMsImV4cCI6MjExMTYyNjY3M30.worM4kAEV5rJi7ODp8aqIx6AVXEoTQDAT5n5fc3iBNw';

let supabaseClient = null;
const badgeConexion = document.getElementById('estado-conexion');

if (SUPABASE_URL.startsWith('https://') && SUPABASE_ANON_KEY.startsWith('eyJ')) {
  supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
} else {
  badgeConexion.textContent = 'Revisar claves de Supabase';
  badgeConexion.className = 'text-xs font-medium px-3 py-1 rounded-full bg-amber-100 text-amber-800 w-fit';
}

// Referencias del DOM
const selectIndustria = document.getElementById('select-industria');
const selectProvincia = document.getElementById('select-provincia');
const selectCiudad = document.getElementById('select-ciudad');
const btnBuscar = document.getElementById('btn-buscar');
const tablaResultados = document.getElementById('tabla-resultados');
const barraAcciones = document.getElementById('barra-acciones');
const contadorSeleccionados = document.getElementById('contador-seleccionados');
const checkTodos = document.getElementById('check-todos');

let empresasActuales = [];

const PROVINCIAS_FALLBACK = [
  "Buenos Aires", "Catamarca", "Chaco", "Chubut", "Ciudad Autónoma de Buenos Aires",
  "Córdoba", "Corrientes", "Entre Ríos", "Formosa", "Jujuy", "La Pampa", "La Rioja",
  "Mendoza", "Misiones", "Neuquén", "Río Negro", "Salta", "San Juan", "San Luis",
  "Santa Cruz", "Santa Fe", "Santiago del Estero", "Tierra del Fuego", "Tucumán"
];

// 2. Cargar Provincias desde API Georef
async function cargarProvincias() {
  try {
    const res = await fetch('https://apis.datos.gob.ar/georef/api/provincias?campos=id,nombre');
    if (!res.ok) throw new Error('Error en Georef');
    const data = await res.json();
    const nombres = data.provincias
      .map(p => p.nombre)
      .sort((a, b) => a.localeCompare(b));
    poblarSelectProvincias(nombres);
  } catch {
    poblarSelectProvincias(PROVINCIAS_FALLBACK);
  }
}

function poblarSelectProvincias(lista) {
  selectProvincia.innerHTML = '<option value="">Selecciona una provincia</option>';
  lista.forEach(nombre => {
    const opt = document.createElement('option');
    opt.value = nombre;
    opt.textContent = nombre;
    if (nombre === 'Salta') opt.selected = true;
    selectProvincia.appendChild(opt);
  });

  if (selectProvincia.value) {
    cargarCiudades(selectProvincia.value);
  }
}

// 3. Cargar Localidades según la provincia elegida
async function cargarCiudades(nombreProvincia) {
  selectCiudad.disabled = true;
  selectCiudad.classList.add('bg-slate-100');
  selectCiudad.innerHTML = '<option value="">Cargando ciudades...</option>';

  try {
    const url = `https://apis.datos.gob.ar/georef/api/localidades?provincia=${encodeURIComponent(nombreProvincia)}&campos=nombre&max=500`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('Error cargando localidades');
    const data = await res.json();

    const nombresUnicos = [...new Set(data.localidades.map(l => l.nombre))]
      .sort((a, b) => a.localeCompare(b));

    selectCiudad.innerHTML = '';
    nombresUnicos.forEach(ciudad => {
      const opt = document.createElement('option');
      opt.value = ciudad;
      opt.textContent = ciudad;
      if (nombreProvincia === 'Salta' && ciudad.toUpperCase() === 'SALTA') opt.selected = true;
      selectCiudad.appendChild(opt);
    });
  } catch {
    selectCiudad.innerHTML = `<option value="${nombreProvincia}">${nombreProvincia}</option>`;
  } finally {
    selectCiudad.disabled = false;
    selectCiudad.classList.remove('bg-slate-100', 'text-slate-500');
  }
}

selectProvincia.addEventListener('change', (e) => {
  if (e.target.value) cargarCiudades(e.target.value);
});

// 4. Ejecutar búsqueda (Serverless /api/buscar con caché en Supabase)
btnBuscar.addEventListener('click', async () => {
  const industria = selectIndustria.value;
  const provincia = selectProvincia.value;
  const ciudad = selectCiudad.value;

  if (!provincia || !ciudad) {
    alert('Por favor selecciona provincia y ciudad.');
    return;
  }

  btnBuscar.disabled = true;
  btnBuscar.textContent = 'Rastreando empresas...';
  tablaResultados.innerHTML = `
    <tr>
      <td colspan="5" class="p-8 text-center text-slate-500">
        Buscando empresas de <strong>${industria}</strong> en <strong>${ciudad}</strong> y extrayendo correos de RR. HH...
      </td>
    </tr>`;

  try {
    // Si está desplegado en Vercel (http/https), usa el motor de búsqueda completo
    if (window.location.protocol.startsWith('http')) {
      const response = await fetch('/api/buscar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ industria, provincia, ciudad })
      });

      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Error en el servidor de búsqueda');

      empresasActuales = result.empresas || [];
      badgeConexion.textContent = result.fuente === 'cache'
        ? `Cargado desde caché (${empresasActuales.length})`
        : `Rastreo web completado (${empresasActuales.length})`;

      renderizarTabla(empresasActuales);
    } else {
      // Respaldo si abres el HTML localmente con doble clic (file://)
      if (!supabaseClient) throw new Error('Configura tus claves de Supabase en app.js');
      const { data, error } = await supabaseClient
        .from('empresas')
        .select('*')
        .eq('industria', industria)
        .eq('provincia', provincia)
        .ilike('ciudad', `%${ciudad}%`);

      if (error) throw error;
      empresasActuales = data || [];
      renderizarTabla(empresasActuales);
    }
  } catch (err) {
    console.error(err);
    tablaResultados.innerHTML = `<tr><td colspan="5" class="p-8 text-center text-red-500">Error: ${err.message}</td></tr>`;
  } finally {
    btnBuscar.disabled = false;
    btnBuscar.textContent = 'Buscar Correos';
  }
});

// 5. Dibujar tabla y gestionar checkboxes
function renderizarTabla(lista) {
  if (lista.length === 0) {
    barraAcciones.classList.add('hidden');
    tablaResultados.innerHTML = `
      <tr>
        <td colspan="5" class="p-8 text-center text-slate-500">
          No se encontraron correos públicos para <strong>${selectIndustria.value}</strong> en <strong>${selectCiudad.value}</strong>. Prueba con otra ciudad cercana o industria.
        </td>
      </tr>`;
    return;
  }

  barraAcciones.classList.remove('hidden');
  tablaResultados.innerHTML = lista.map((emp, idx) => `
    <tr class="hover:bg-slate-50">
      <td class="p-3.5">
        <input type="checkbox" data-idx="${idx}" class="check-empresa rounded border-slate-300" checked />
      </td>
      <td class="p-3.5 font-medium text-slate-900">${emp.nombre}</td>
      <td class="p-3.5 text-blue-600 font-mono text-xs">${emp.email_rrhh}</td>
      <td class="p-3.5 text-slate-500 text-xs">${emp.sitio_web ? `<a href="${emp.sitio_web}" target="_blank" class="underline hover:text-blue-600">Ver web</a>` : '-'}</td>
      <td class="p-3.5">
        <span class="px-2 py-0.5 text-xs rounded-full ${emp.nivel_confianza === 'alta' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}">
          ${emp.nivel_confianza}
        </span>
      </td>
    </tr>
  `).join('');

  actualizarContador();
}

function obtenerSeleccionados() {
  const checks = document.querySelectorAll('.check-empresa:checked');
  return Array.from(checks).map(c => empresasActuales[c.dataset.idx]);
}

function actualizarContador() {
  contadorSeleccionados.textContent = obtenerSeleccionados().length;
}

tablaResultados.addEventListener('change', actualizarContador);

checkTodos.addEventListener('change', (e) => {
  document.querySelectorAll('.check-empresa').forEach(c => c.checked = e.target.checked);
  actualizarContador();
});

document.getElementById('btn-copiar').addEventListener('click', () => {
  const emails = obtenerSeleccionados().map(e => e.email_rrhh).join(', ');
  navigator.clipboard.writeText(emails);
  alert(`Copiados ${obtenerSeleccionados().length} correos al portapapeles.`);
});

document.getElementById('btn-gmail-cco').addEventListener('click', () => {
  const seleccionados = obtenerSeleccionados();
  if (seleccionados.length === 0) return;
  const bcc = seleccionados.map(e => e.email_rrhh).join(',');
  const asunto = encodeURIComponent(`Postulación espontánea - ${selectIndustria.value}`);
  window.open(`https://mail.google.com/mail/?view=cm&fs=1&bcc=${bcc}&su=${asunto}`, '_blank');
});

// Inicializar
cargarProvincias();