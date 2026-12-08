# Respaldos de la base

El plan gratis de Supabase **no** respalda la base. Por eso cada noche (3:00 a. m., hora de la Ciudad de México) GitHub Actions guarda una copia cifrada en el bucket privado `mavros-backups` de R2 (`.github/workflows/db-backup.yml`, OPS-09).

- **Qué guarda:** todos los datos: usuarios y sus contraseñas cifradas, perfiles, películas, series, progreso, listas, pedidos y el registro de archivos de Storage. También guarda roles y esquema como referencia.
- **Qué no guarda:**
  - Los videos. Ya viven en R2.
  - Los **archivos** de Supabase Storage: las copias optimizadas de pósters y los APK.
    - Los pósters se recuperan con `pnpm tmdb:completar` o volviendo a guardar la película.
    - Los APK se recompilan con `pnpm android:release`.
- **Cuánto dura:** cada respaldo se borra solo a los 30 días (regla de ciclo de vida `borrar-30-dias`). Siempre hay unos 30.
- **Cifrado:** AES-256 con la frase `BACKUP_PASSPHRASE`. **Sin esa frase los respaldos no sirven**, así que guárdala en tu gestor de contraseñas.

## Configurar (una sola vez)

En la raíz del repo, cada comando te pide el valor y lo pega como secreto de GitHub. Ningún valor queda en el repo ni en los logs.

1. **Conexión a la base.**
   - En Supabase, ve a tu proyecto, botón **Connect**, y copia la cadena **Session pooler**. Funciona por IPv4, que es lo que tienen los servidores de GitHub.
   - Cambia `[YOUR-PASSWORD]` por la contraseña de la base. Si tiene símbolos, codifícalos para URL (`@` → `%40`, `#` → `%23`, `/` → `%2F`).
   ```bash
   gh secret set SUPABASE_DB_URL
   ```
2. **Frase de cifrado.** Usa una larga y nueva, y guárdala **antes** en tu gestor de contraseñas.
   ```bash
   gh secret set BACKUP_PASSPHRASE
   ```
3. **Clave de R2 solo para respaldos.**
   - En Cloudflare, ve a R2, **Manage API tokens**, **Create User API token**.
   - Elige permiso **Object Read & Write** y limítala **solo** al bucket `mavros-backups`.
   - Copia el *Access Key ID* y el *Secret Access Key*.
   ```bash
   gh secret set R2_BACKUP_ACCESS_KEY_ID
   ```
   ```bash
   gh secret set R2_BACKUP_SECRET_ACCESS_KEY
   ```
4. **Account ID de Cloudflare.** Está en la portada de R2, a la derecha.
   ```bash
   gh secret set R2_ACCOUNT_ID
   ```
5. **Probarlo ya, sin esperar a la noche.**
   ```bash
   gh workflow run db-backup.yml
   ```
   El run debe terminar en verde con "Respaldo subido: db/mavros-db-….tar.gz.enc".

Si falta algún secreto, el run falla con "Faltan secretos del repo: …" y GitHub te avisa por correo.

## Restaurar (si algún día se pierde la base)

**Nunca cargues un respaldo encima de la base en uso.** Siempre se restaura en un proyecto **nuevo**.

1. **Baja el respaldo.** En Cloudflare, ve a R2, `mavros-backups`, `db/`, y descarga el más reciente.
2. **Ábrelo para ver qué trae.** Solo descifra.
   ```bash
   BACKUP_PASSPHRASE='…' scripts/db-restore.sh mavros-db-….tar.gz.enc ./restaurado
   ```
3. **Crea un proyecto nuevo en Supabase** y aplícale las migraciones del repo:
   ```bash
   pnpm exec supabase db push --db-url 'postgresql://…proyecto nuevo…'
   ```
4. **Carga los datos.** Es todo o nada: si algo falla, no queda nada a medias.
   ```bash
   BACKUP_PASSPHRASE='…' RESTORE_DB_URL='postgresql://…proyecto nuevo…' scripts/db-restore.sh mavros-db-….tar.gz.enc ./restaurado --cargar
   ```
5. **Apunta todo al proyecto nuevo:**
   - En Vercel, cambia la URL y las claves del proyecto nuevo.
   - En las apps (Android, tele, iPad), cambia la URL y la clave pública y publica versiones nuevas.
   - Las sesiones viejas dejan de servir, así que cada quien vuelve a iniciar sesión **con su misma contraseña**.

Este proceso (respaldar, borrar la base, restaurar y comparar) se probó completo contra el Supabase local.

## Ojo

- **GitHub pausa los workflows programados** de repos públicos después de 60 días sin commits. Te avisa por correo antes; si pasa, reactívalo en la pestaña Actions.
- **Si cambias la contraseña de la base**, actualiza `SUPABASE_DB_URL`.
