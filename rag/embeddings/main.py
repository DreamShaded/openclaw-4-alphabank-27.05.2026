import os
from contextlib import asynccontextmanager
from typing import Dict, List, Optional

from fastapi import FastAPI
from FlagEmbedding import BGEM3FlagModel, FlagReranker
from pydantic import BaseModel

EMBED_MODEL = os.environ.get("EMBEDDING_MODEL", "BAAI/bge-m3")
RERANK_MODEL = os.environ.get("RERANK_MODEL", "BAAI/bge-reranker-v2-m3")
USE_FP16 = os.environ.get("USE_FP16", "1") == "1"
DEVICE = os.environ.get("DEVICE", "cuda")
BATCH_SIZE = int(os.environ.get("BATCH_SIZE", "32"))
MAX_LENGTH = int(os.environ.get("MAX_LENGTH", "8192"))

state: Dict[str, object] = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state["embed"] = BGEM3FlagModel(EMBED_MODEL, use_fp16=USE_FP16, devices=DEVICE)
    state["rerank"] = FlagReranker(RERANK_MODEL, use_fp16=USE_FP16, devices=DEVICE)
    yield
    state.clear()


app = FastAPI(lifespan=lifespan)


class EmbedRequest(BaseModel):
    input: List[str]
    dense: bool = True
    sparse: bool = True


class EmbedItem(BaseModel):
    index: int
    dense: Optional[List[float]] = None
    sparse: Optional[Dict[str, float]] = None


class EmbedResponse(BaseModel):
    model: str
    data: List[EmbedItem]


class RerankRequest(BaseModel):
    query: str
    documents: List[str]
    top_n: Optional[int] = None


class RerankItem(BaseModel):
    index: int
    score: float


class RerankResponse(BaseModel):
    model: str
    results: List[RerankItem]


@app.get("/health")
def health() -> Dict[str, str]:
    ready = bool(state.get("embed")) and bool(state.get("rerank"))
    return {"status": "ok" if ready else "loading", "embed_model": EMBED_MODEL, "rerank_model": RERANK_MODEL}


@app.post("/embed", response_model=EmbedResponse)
def embed(req: EmbedRequest) -> EmbedResponse:
    model = state["embed"]
    out = model.encode(  # type: ignore[union-attr]
        req.input,
        batch_size=BATCH_SIZE,
        max_length=MAX_LENGTH,
        return_dense=req.dense,
        return_sparse=req.sparse,
        return_colbert_vecs=False,
    )
    items: List[EmbedItem] = []
    dense_arr = out.get("dense_vecs") if req.dense else None
    sparse_arr = out.get("lexical_weights") if req.sparse else None
    for i in range(len(req.input)):
        items.append(
            EmbedItem(
                index=i,
                dense=(dense_arr[i].tolist() if dense_arr is not None else None),
                sparse=(
                    {str(k): float(v) for k, v in sparse_arr[i].items()}
                    if sparse_arr is not None
                    else None
                ),
            )
        )
    return EmbedResponse(model=EMBED_MODEL, data=items)


@app.post("/rerank", response_model=RerankResponse)
def rerank(req: RerankRequest) -> RerankResponse:
    if not req.documents:
        return RerankResponse(model=RERANK_MODEL, results=[])
    model = state["rerank"]
    pairs = [[req.query, doc] for doc in req.documents]
    scores = model.compute_score(pairs, normalize=True, batch_size=BATCH_SIZE)  # type: ignore[union-attr]
    if isinstance(scores, float):
        scores = [scores]
    ranked = sorted(
        ((i, float(s)) for i, s in enumerate(scores)),
        key=lambda x: x[1],
        reverse=True,
    )
    if req.top_n is not None:
        ranked = ranked[: req.top_n]
    return RerankResponse(
        model=RERANK_MODEL,
        results=[RerankItem(index=i, score=s) for i, s in ranked],
    )
