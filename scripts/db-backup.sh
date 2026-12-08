#!/usr/bin/env bash
# Respaldo cifrado de la base de Supabase (OPS-09).
#
#   SUPABASE_DB_URL=postgresql://...  BACKUP_PASSPHRASE=...  scripts/db-backup.sh <carpeta-salida>
#
# Deja en <carpeta-salida> un solo archivo mavros-db-<fecha>.tar.gz.enc con:
#   roles.sql   roles propios del clúster
#   schema.sql  esquema de la app (referencia; para restaurar se usan las migraciones del repo)
#   data.sql    datos de todas las tablas, incluidos los usuarios (auth.users)
# Cifrado con AES-256 (openssl, clave derivada con PBKDF2) y la frase BACKUP_PASSPHRASE:
# sin ella el archivo no sirve de nada. gzip detecta si el archivo se corrompió.
# Imprime la ruta del archivo. Para abrirlo y restaurarlo: scripts/db-restore.sh (docs/RESPALDOS.md).
set -euo pipefail

: "${SUPABASE_DB_URL:?Falta SUPABASE_DB_URL (cadena de conexión de la base)}"
: "${BACKUP_PASSPHRASE:?Falta BACKUP_PASSPHRASE (frase para cifrar el respaldo)}"
OUT=${1:?Uso: scripts/db-backup.sh <carpeta-salida>}
mkdir -p "$OUT"

SUPABASE=${SUPABASE_BIN:-supabase}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

"$SUPABASE" db dump --remote="$SUPABASE_DB_URL" --role-only -f "$WORK/roles.sql"
"$SUPABASE" db dump --remote="$SUPABASE_DB_URL" -f "$WORK/schema.sql"
# Tablas internas de Storage que la app no usa y que el usuario postgres no puede escribir al restaurar
SKIP=storage.buckets_analytics,storage.buckets_vectors,storage.vector_indexes,storage.iceberg_namespaces,storage.iceberg_tables,supabase_functions.hooks
"$SUPABASE" db dump --remote="$SUPABASE_DB_URL" --data-only --use-copy -x "$SKIP" -f "$WORK/data.sql"

# Un respaldo sin usuarios o sin películas no sirve: mejor fallar y que llegue el aviso
for table in '"auth"."users"' '"public"."movies"' '"public"."profiles"'; do
  grep -q "^COPY $table" "$WORK/data.sql" || { echo "El respaldo no trae $table" >&2; exit 1; }
done

FILE="$OUT/mavros-db-$(date -u +%Y-%m-%dT%H%MZ).tar.gz.enc"
tar -C "$WORK" -czf - roles.sql schema.sql data.sql |
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass fd:3 -out "$FILE" 3<<<"$BACKUP_PASSPHRASE"
echo "$FILE"
