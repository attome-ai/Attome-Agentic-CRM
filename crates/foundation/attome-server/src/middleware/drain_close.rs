//! AB7-T10: while this node drains (`AppState::draining`, set at the shutdown
//! signal, a drain delay before the listener closes), every HTTP/1 response
//! says `Connection: close`. A client then opens its next request on a new
//! connection, which the shared socket gives to the node that keeps
//! serving, instead of reusing a keep-alive connection this node is about to
//! close. Without it the drain exercise lost a `PATCH` to exactly that race:
//! it was sent on a connection the old server closed as idle the moment its
//! listener stopped, and a client does not retry a non-idempotent request.
//!
//! HTTP/2 forbids connection-specific headers (RFC 9113 §8.2.2) and ends a
//! connection with `GOAWAY` instead, which the graceful shutdown already
//! sends, so only HTTP/1.x responses get the header.

use std::sync::atomic::Ordering;

use axum::extract::{Request, State};
use axum::http::{HeaderValue, Version, header};
use axum::middleware::Next;
use axum::response::Response;

use crate::state::AppState;

/// Whether a response to a request of `version` gets `Connection: close`.
fn closes(version: Version, draining: bool) -> bool {
    draining
        && matches!(
            version,
            Version::HTTP_09 | Version::HTTP_10 | Version::HTTP_11
        )
}

pub async fn drain_close(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let version = req.version();
    let mut response = next.run(req).await;
    if closes(version, state.draining.load(Ordering::Relaxed)) {
        response
            .headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_draining_node_closes_http1_connections() {
        assert!(closes(Version::HTTP_11, true));
        assert!(closes(Version::HTTP_10, true));
        assert!(!closes(Version::HTTP_11, false));
        assert!(!closes(Version::HTTP_2, true));
        assert!(!closes(Version::HTTP_3, true));
    }
}
