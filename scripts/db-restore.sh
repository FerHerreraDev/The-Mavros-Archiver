#!/usr/bin/env bash
# Abre un respaldo de scripts/db-backup.sh y, si se pide, lo carga en una base (OPS-10).
#
#   BACKUP_PASSPHRASE=...  scripts/db-restore.sh <respaldo.tar.gz.enc> <carpeta>
#       solo descifra: deja roles.sql, schema.sql y data.sql en <carpeta>
#
#   BACKUP_PASSPHRASE=...  RESTORE_DB_URL=postgresql://...  scripts/db-restore.sh <respaldo> <carpeta> --cargar
#       además carga los datos en RESTORE_DB_URL. Esa base debe ser NUEVA y ya tener las
#       migraciones del repo (supabase db push): nunca cargues encima de la base en uso.
#       Sin psql instalado usa el de Docker (postgres:17). PSQL="..." cambia el comando.
set -euo pipefail

: "${BACKUP_PASSPHRASE:?Falta BACKUP_PASSPHRASE (la frase con la que se cifró)}"
FILE=${1:?Uso: scripts/db-restore.sh <respaldo.tar.gz.enc> <carpeta> [--cargar]}
DIR=${2:?Uso: scripts/db-restore.sh <respaldo.tar.gz.enc> <carpeta> [--cargar]}
mkdir -p "$DIR"

openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass fd:3 -in "$FILE" 3<<<"$BACKUP_PASSPHRASE" |
  tar -C "$DIR" -xzf -
echo "Descifrado en $DIR: $(cd "$DIR" && ls | tr '\n' ' ')"

[[ "${3:-}" == --cargar ]] || exit 0
: "${RESTORE_DB_URL:?Falta RESTORE_DB_URL (la base NUEVA donde cargar)}"
if [[ -z "${PSQL:-}" ]]; then
  if command -v psql >/dev/null; then PSQL=psql; else PSQL='docker run --rm -i postgres:17 psql'; fi
fi

# Todo o nada. Sin disparadores ni llaves foráneas mientras se copia (así lo indica Supabase).
# Las migraciones ya crearon los buckets de Storage: se reemplazan por los del respaldo.
{
  echo 'SET session_replication_role = replica;'
  echo 'DELETE FROM storage.buckets;'
  cat "$DIR/data.sql"
} | $PSQL "$RESTORE_DB_URL" --single-transaction -v ON_ERROR_STOP=1 -q
echo "Datos cargados en la base nueva."
