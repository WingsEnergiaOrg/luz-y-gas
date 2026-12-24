# Luz y gas

Pantalla de Wings Energía con el precio de la luz y del gas en España: https://wingsenergiaorg.github.io/luz-y-gas/

Pensada para una tele o un monitor: pasa sola de una vista a otra. Con el ratón encima salen los botones de pantalla completa y pausa; también valen `F`, la barra espaciadora y las flechas.

- `web/`: lo que se publica (`index.html`, el logo, `data.json` con los precios y `noticias.json`).
- `actualizar.mjs`: descarga los datos. Necesita Node 22 o posterior y nada más: `node actualizar.mjs`.
- `.github/workflows/refrescar.yml`: lo ejecuta cinco veces al día en GitHub (hacia las 7:30, 12:00, 14:00, 17:00 y 22:00, hora de Madrid) y publica la web. También se puede lanzar a mano en la pestaña Actions.

Fuentes: Red Eléctrica (PVPC, mercado y generación), OMIE (precio de mañana), MIBGAS (gas) y El Periódico de la Energía (noticias). Las noticias se eligen por palabras clave; los temas y lo que se descarta están en `TEMAS` y `FUERA`, dentro de `actualizar.mjs`.

Si no hay precio regulado de hoy, no se publica y se queda la versión anterior.
