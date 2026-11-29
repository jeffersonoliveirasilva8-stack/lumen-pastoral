#!/usr/bin/env bash
# Teste de CONCORRÊNCIA da migration 246: duas transações reais simultâneas
# (uma responde, outra encerra). Local e descartável - NÃO rodar em produção.
# Requer um cluster Postgres local com track_commit_timestamp=on, rodando como
# usuário postgres. Uso: bash 246_consultas_disponibilidade_concorrencia.sh
set -euo pipefail
D="$(cd "$(dirname "$0")" && pwd)"; M="$D/.."
DB=t246c
P() { runuser -u postgres -- psql -q -t -A -v ON_ERROR_STOP=1 -d $DB "$@"; }
PF() { runuser -u postgres -- psql -q -t -A -v ON_ERROR_STOP=1 -d $DB; }
fail() { echo "FALHOU: $*"; exit 1; }
[ "$(runuser -u postgres -- psql -q -t -A -d postgres -c 'SHOW track_commit_timestamp')" = on ] || fail "habilite track_commit_timestamp=on e reinicie o cluster"

novo_banco() {
  runuser -u postgres -- dropdb --if-exists $DB; runuser -u postgres -- createdb $DB
  PF < "$D/246_consultas_disponibilidade_stubs.sql" >/dev/null
  PF < "$M/246_consultas_disponibilidade.sql" >/dev/null
  PF < "$D/246_consultas_disponibilidade_concorrencia_seed.sql" >/dev/null
  CID=$(PF <<'SQL'
SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false);
SELECT (coord_salvar_consulta('10000000-0000-0000-0000-000000000001',NULL,jsonb_build_object('titulo','Missa 6h','hora_inicio','06:00',
 'prazo_resposta',(now()+interval '2 days')::text,'publico','todos',
 'datas',jsonb_build_array((current_date+2)::text,(current_date+3)::text,(current_date+4)::text),
 'funcoes',jsonb_build_array(jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000001','quantidade',2),jsonb_build_object('ministerio_id','e0000000-0000-0000-0000-000000000002','quantidade',1))))->>'id');
SQL
  ); CID=$(echo "$CID" | tail -1)
  P -c "SELECT set_config('test.uid','c0000000-0000-0000-0000-000000000001',false); SELECT coord_publicar_consulta('$CID')" >/dev/null
}
UID_ANA=b0000000-0000-0000-0000-000000000001
ADM=c0000000-0000-0000-0000-000000000001

echo "=== A. responder entra primeiro e demora; encerrar chega durante a resposta"
novo_banco
( P -c "BEGIN; SELECT set_config('test.uid','$UID_ANA',true); SELECT tst_responder('$CID'); SELECT pg_sleep(2); COMMIT" >/dev/null ) &
sleep 0.7
T0=$(date +%s.%N)
P -c "BEGIN; SELECT set_config('test.uid','$ADM',true); SELECT coord_encerrar_consulta('$CID'); COMMIT" >/dev/null
T1=$(date +%s.%N); wait
BLOQ=$(echo "$T1 - $T0" | bc)
echo "encerrar ficou bloqueado ${BLOQ}s esperando a resposta commitar"
awk "BEGIN{exit !($BLOQ > 1.0)}" || fail "encerrar nao esperou a resposta em andamento"
N=$(P -c "SELECT count(*) FROM consulta_disponibilidade_respostas WHERE consulta_id='$CID'")
[ "$N" = 6 ] || fail "esperava resposta completa da Ana (6 = 3 datas x 2 funcoes), obtido $N"
OK=$(P -c "SELECT max(pg_xact_commit_timestamp(r.xmin)) <= pg_xact_commit_timestamp(c.xmin) FROM consulta_disponibilidade_respostas r, consultas_disponibilidade c WHERE c.id='$CID' AND r.consulta_id=c.id GROUP BY c.xmin")
[ "$OK" = t ] || fail "resposta commitada DEPOIS do encerramento"
echo "ok: resposta em andamento foi concluida antes do encerramento efetivo ($N linhas, commit anterior ao do encerramento)"

echo "=== B. encerrar entra primeiro e demora; responder chega durante o encerramento"
novo_banco
( P -c "BEGIN; SELECT set_config('test.uid','$ADM',true); SELECT coord_encerrar_consulta('$CID'); SELECT pg_sleep(2); COMMIT" >/dev/null ) &
sleep 0.7
T0=$(date +%s.%N)
set +e
SAIDA=$(runuser -u postgres -- psql -q -t -A -d $DB -c "BEGIN; SELECT set_config('test.uid','$UID_ANA',true); SELECT tst_responder('$CID'); COMMIT" 2>&1)
set -e
T1=$(date +%s.%N); wait
BLOQ=$(echo "$T1 - $T0" | bc)
echo "responder ficou bloqueado ${BLOQ}s; recusa: $(echo "$SAIDA" | grep -i erro | head -1)"
awk "BEGIN{exit !($BLOQ > 1.0)}" || fail "responder nao esperou o encerramento"
echo "$SAIDA" | grep -qi "encerrad" || fail "responder deveria ser recusado apos encerramento: $SAIDA"
N=$(P -c "SELECT count(*) FROM consulta_disponibilidade_respostas WHERE consulta_id='$CID'")
[ "$N" = 0 ] || fail "ha $N respostas gravadas apos encerramento"
echo "ok: nenhuma resposta aceita depois do encerramento efetivo (0 linhas)"

echo "=== C. estresse: pgbench respondendo em paralelo enquanto a coordenação encerra"
novo_banco
cat > /tmp/cc_resp.sql <<SQL
\set n random(1,4)
SELECT tst_tenta('b0000000-0000-0000-0000-00000000000' || :n, '$CID');
SQL
chmod 644 /tmp/cc_resp.sql
( runuser -u postgres -- pgbench -n -c 8 -j 4 -T 4 -f /tmp/cc_resp.sql $DB > /tmp/cc_pgb.txt 2>&1 ) &
sleep 1.5
P -c "BEGIN; SELECT set_config('test.uid','$ADM',true); SELECT coord_encerrar_consulta('$CID'); COMMIT" >/dev/null
wait
grep -E "number of transactions actually processed|number of failed" /tmp/cc_pgb.txt || true
TOT=$(P -c "SELECT count(*) FROM consulta_disponibilidade_respostas WHERE consulta_id='$CID'")
DEPOIS=$(P -c "SELECT count(*) FROM consulta_disponibilidade_respostas r, consultas_disponibilidade c WHERE c.id='$CID' AND r.consulta_id=c.id AND pg_xact_commit_timestamp(r.xmin) > pg_xact_commit_timestamp(c.xmin)")
DEST=$(P -c "SELECT count(*) FROM consulta_disponibilidade_destinatarios WHERE consulta_id='$CID' AND respondido_em IS NOT NULL AND pg_xact_commit_timestamp(xmin) > (SELECT pg_xact_commit_timestamp(xmin) FROM consultas_disponibilidade WHERE id='$CID')")
echo "tentativas: $(P -c "SELECT resultado, count(*) FROM (SELECT split_part(resultado,':',1) resultado FROM tst_log) x GROUP BY 1" | tr '\n' ' ')"
echo "respostas gravadas: $TOT; commitadas depois do encerramento: $DEPOIS; destinatarios marcados depois: $DEST"
[ "$TOT" -gt 0 ] || fail "estresse nao gravou nada (teste invalido)"
[ "$(P -c "SELECT count(*) FROM tst_log WHERE resultado LIKE 'recusada%'")" -gt 0 ] || fail "nenhuma tentativa foi recusada (encerramento nao colidiu com a carga)"
[ "$DEPOIS" = 0 ] && [ "$DEST" = 0 ] || fail "ha escrita depois do encerramento"
echo "ok: nenhuma escrita depois do encerramento efetivo sob carga"
echo "TODOS OS TESTES DE CONCORRENCIA PASSARAM"
