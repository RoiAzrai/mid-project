-- RAG vectors (decision 52 and 54). Additive only: this file may run any number of times and never
-- drops, alters or deletes anything. A change to these tables is a new file, 002_*.sql.
-- No note or handbook text is stored: ids, an HMAC of the chunk text, the chunker fingerprint, the
-- embedding model id, the dimension and the vector. `embedding` has no fixed length so a vector of
-- another size can be stored and is never matched: a query only reads rows whose `dimension` equals
-- its own length. (A typed vector(1024) column comes with the ANN index, a later stage.)

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS patient_chunks (
    patient_id text NOT NULL,
    note_id    text NOT NULL,
    chunk_no   integer NOT NULL,
    text_hmac  text NOT NULL,
    chunker    text NOT NULL,
    model_id   text NOT NULL,
    dimension  integer NOT NULL,
    embedding  vector NOT NULL,
    PRIMARY KEY (patient_id, note_id, chunk_no),
    CHECK (dimension = vector_dims(embedding))
);

CREATE TABLE IF NOT EXISTS handbook_sections (
    text_hmac text PRIMARY KEY,
    chunker   text NOT NULL,
    model_id  text NOT NULL,
    dimension integer NOT NULL,
    embedding vector NOT NULL,
    CHECK (dimension = vector_dims(embedding))
);
