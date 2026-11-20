# Flujo de reel por escena

Al pie del Inspector: Capa de reel, Continuidad y Variantes / Revisar empalmes.
La capa permite elegir toma o escena; inicio/fin se expresan en segundos.
Textos y voz viajan como SRT separados (no quemados sobre el MP4).
La musica y el ambiente son instrucciones de texto para el prompt, sin generar audio.
Las fichas de continuidad guardan sus referencias en assets/; marcar Usar en esta toma
asigna @Image1, @Image2... y copia esas referencias al paquete de cada toma.
Importar clip generado copia un archivo local a assets/ y permite elegir la variante activa.
En la segunda toma y siguientes, Revisar empalmes compara ultimo/primer cuadro del
boceto y de las variantes activas; las notas quedan guardadas en la toma entrante.
El video debe ser decodificable por Electron (preferir MP4 H.264).
Zona segura 9:16 se activa desde el visor y se dibuja sobre la vista de toma o su PIP.
Es una guia del editor; nunca entra en los cuadros exportados.
export_scene genera SRT de escena con offsets y SRT por toma, guias PNG y
prompt_imagen.txt. No llama servicios de generacion ni consume creditos.
Prueba reproducible: node prueba-fase2.mjs <carpeta-salida> despues de npm run build.
La prueba usa una muestra de color como referencia de utileria y un clip de previs
como variante de ensayo; no genera ni suplanta la cara de ninguna persona.
