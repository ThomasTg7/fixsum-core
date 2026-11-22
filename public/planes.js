'use strict';

const marketingConfig = fetch('/planes/config', { signal: AbortSignal.timeout(5000) })
  .then((response) => response.ok ? response.json() : {})
  .catch(() => ({}));

marketingConfig.then(({ demo }) => {
  if (!demo) return;
  if (location.pathname === '/' && ['#cotizar', '#nosotros'].includes(location.hash)) {
    location.replace('/servicio-tecnico' + location.hash);
    return;
  }
  document.querySelectorAll('[data-demo-only]').forEach((control) => { control.hidden = false; });
});

const contactForm = document.querySelector('#contact-form');
if (contactForm) {
  const plans = {
    esencial: 'Configuración inicial de órdenes, seguimiento y apoyo por correo.',
    profesional: 'Inventario, permisos y una revisión mensual de hasta 30 minutos.',
    equipo: 'Capacitación, apoyo en integraciones y una sesión mensual de hasta 60 minutos.',
  };
  const previousPlans = { autogestion: 'esencial', 'puesta-en-marcha': 'profesional', acompanamiento: 'equipo' };
  const select = contactForm.elements.plan;
  const requested = new URLSearchParams(location.search).get('plan');
  const selected = Object.hasOwn(previousPlans, requested) ? previousPlans[requested] : requested;
  const draft = document.querySelector('#contact-draft');
  const message = document.querySelector('#draft-message');
  const status = document.querySelector('#contact-status');
  const emailLink = document.querySelector('#draft-email');
  const planTotal = document.querySelector('#plan-total');
  const money = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' });
  const planName = () => select.value ? select.selectedOptions[0].textContent : 'Por definir';
  const displayPlan = () => {
    document.querySelector('#contact-plan-name').textContent = planName();
    document.querySelector('#contact-plan-description').textContent = plans[select.value] || 'Puedes elegir una opción en el formulario.';
    const price = select.selectedOptions[0].dataset.price;
    planTotal.hidden = !price;
    planTotal.textContent = price ? money.format(price) + ' CLP al mes' : '';
  };
  if (Object.hasOwn(plans, selected)) select.value = selected;
  displayPlan();
  select.addEventListener('change', displayPlan);
  contactForm.addEventListener('input', () => { draft.hidden = true; });
  contactForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    for (const name of ['name', 'workshop', 'message']) {
      const field = contactForm.elements[name];
      field.value = field.value.trim();
    }
    if (!contactForm.reportValidity()) return;
    const { contact_email: address } = await marketingConfig;
    const data = new FormData(contactForm);
    const value = (name) => data.get(name).trim();
    const subject = 'Consulta Fixsum — ' + planName();
    const lines = [
      'Plan: ' + planName(), 'Nombre: ' + value('name'), 'Taller: ' + value('workshop'), 'Correo: ' + value('email'),
      ...(value('phone') ? ['Teléfono: ' + value('phone')] : []), '', value('message'),
    ];
    message.value = lines.join('\n');
    emailLink.hidden = !address;
    if (address) emailLink.href = 'mailto:' + address + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(lines.join('\r\n'));
    status.textContent = address
      ? 'Abre tu aplicación de correo para enviar la consulta o copia el mensaje.'
      : 'El sitio aún no tiene un correo de contacto configurado. Puedes copiar tu mensaje.';
    draft.hidden = false;
    document.querySelector('#draft-title').focus();
  });
  document.querySelector('#draft-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(message.value);
      status.textContent = 'Mensaje copiado.';
    } catch {
      message.focus();
      message.select();
      status.textContent = 'Seleccionamos el texto para que puedas copiarlo.';
    }
  });
  document.querySelector('#prepare-contact').disabled = false;
}
