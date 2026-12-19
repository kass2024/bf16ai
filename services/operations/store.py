"""PostgreSQL access with a narrowly scoped operations role."""
from contextlib import contextmanager
import os

import psycopg
from psycopg.rows import dict_row


@contextmanager
def transaction():
    with psycopg.connect(
        host=os.environ.get("OPS_DB_HOST", "postgres"),
        dbname=os.environ.get("OPS_DB_NAME", "flashapi"),
        user=os.environ.get("OPS_DB_USER", "flashops"),
        password=os.environ["OPS_DB_PASSWORD"],
        connect_timeout=5,
        row_factory=dict_row,
    ) as connection:
        yield connection


def audit(db, event, actor, subject, reference=None):
    db.execute(
        "INSERT INTO flashops.audit (event, actor, subject, reference) VALUES (%s,%s,%s,%s)",
        (event, actor, subject, reference),
    )
