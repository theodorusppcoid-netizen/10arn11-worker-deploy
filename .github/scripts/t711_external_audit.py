import os, json, hashlib, urllib.request, urllib.error
from pathlib import Path
from datetime import datetime, timezone

base=os.environ["WORKER_URL"].rstrip("/")
root=Path(".")
report={
 "stage":"T7.11",
 "timestamp_utc":datetime.now(timezone.utc).isoformat(),
 "external_environment":"GitHub-hosted Actions runner",
 "worker":base,
 "tests":{},
 "decision":"GLOBAL_HOLD"
}

def probe(path):
    url=base+path
    req=urllib.request.Request(
        url,
        headers={"User-Agent":"10ARN11-T711-External-Audit/1.0"},
        method="GET"
    )
    try:
        with urllib.request.urlopen(req,timeout=15) as r:
            data=r.read(65536)
            return {
                "status":r.status,
                "content_type":r.headers.get("Content-Type",""),
                "bytes_received":len(data),
                "sha256_prefix":hashlib.sha256(data).hexdigest()[:16]
            }
    except urllib.error.HTTPError as e:
        return {"status":e.code,"error":"HTTP_ERROR"}
    except Exception as e:
        return {"status":None,"error":type(e).__name__}

paths=[
    "/",
    "/health",
    "/status",
    "/api/health",
    "/p2p",
    "/peer",
    "/broadcast",
    "/api/peer",
    "/api/broadcast"
]

for p in paths:
    report["tests"]["http"+p]=probe(p)

root_result=report["tests"]["http/"]
report["tests"]["external_worker_reachable"]=(
    isinstance(root_result.get("status"),int)
    and 200 <= root_result["status"] < 300
)

# Inspect actual checked-out repository source.
extensions={".js",".mjs",".cjs",".ts",".py",".go",".rs"}
excluded={"node_modules",".git","vendor","dist"}

files=[]
for p in root.rglob("*"):
    if not p.is_file() or p.suffix not in extensions:
        continue
    if any(part in excluded for part in p.parts):
        continue
    try:
        if p.stat().st_size > 2_000_000:
            continue
        files.append((p,p.read_text(errors="ignore")))
    except Exception:
        pass

combined="\n".join(t for _,t in files).lower()

signals={
 "worker_fetch_handler":("fetch(" in combined or "fetch =" in combined),
 "websocket_support":("websocketpair" in combined or "websocket" in combined),
 "peer_protocol":("peer_id" in combined or "peer-id" in combined),
 "transaction_logic":("transaction" in combined or "txid" in combined),
 "broadcast_logic":("broadcast" in combined),
 "cryptographic_auth":(
     "createhmac" in combined or
     "hmac.new" in combined or
     "crypto.subtle" in combined
 ),
 "durable_object":("durableobject" in combined)
}

report["repository_inspection"]={
 "source_files_inspected":len(files),
 "signals":signals
}

# Candidate detection is not proof of runtime integration.
candidate=(
    signals["worker_fetch_handler"]
    and signals["websocket_support"]
    and signals["peer_protocol"]
    and signals["transaction_logic"]
    and signals["cryptographic_auth"]
)

report["tests"]["integration_candidate_found"]=candidate
report["tests"]["existing_10arn11_runtime_integration"]="NOT VERIFIED"

# A GitHub runner proves external reachability, not an independent
# blockchain operator or a second country.
report["tests"]["external_runner_reachability"]=(
    "PASS" if report["tests"]["external_worker_reachable"]
    else "FAIL"
)
report["tests"]["independent_real_blockchain_peer"]="NOT VERIFIED"
report["tests"]["global_cross_country_transaction_broadcast"]="NOT VERIFIED"
report["tests"]["operator_independence"]="NOT VERIFIED"

report["limitations"]=[
 "GitHub Actions runner is external infrastructure, not a verified independent blockchain operator.",
 "HTTP reachability does not prove P2P transaction broadcast.",
 "No transaction was submitted to an undocumented endpoint.",
 "A Worker route candidate does not prove runtime integration.",
 "No second country or independent validator was verified."
]

report["decision"]="EXTERNAL_HTTP_PASS_GLOBAL_HOLD" if (
    report["tests"]["external_worker_reachable"]
) else "HOLD"

out=Path("t711-external-evidence")
out.mkdir(exist_ok=True)
target=out/"T7_11_EXTERNAL_VERIFICATION.json"
target.write_text(json.dumps(report,indent=2)+"\n")

print(json.dumps(report,indent=2))
print("EVIDENCE:",target)
