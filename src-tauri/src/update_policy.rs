use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};

fn decode(encoded: &str) -> Option<String> {
    String::from_utf8(STANDARD.decode(encoded).ok()?).ok()
}

fn verify(key: &str, payload: &str, signature: &str) -> Option<()> {
    let key = PublicKey::decode(&decode(key)?).ok()?;
    let signature = Signature::decode(&decode(signature)?).ok()?;
    key.verify(payload.as_bytes(), &signature, false).ok()
}

#[tauri::command]
pub fn verify_update_policy(payload: String, signature: String) -> bool {
    let Ok(config) = serde_json::from_str::<serde_json::Value>(include_str!("../tauri.conf.json"))
    else {
        return false;
    };
    config["plugins"]["updater"]["pubkey"]
        .as_str()
        .is_some_and(|key| verify(key, &payload, &signature).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_policy_rejects_changed_payload_and_wrong_key() {
        let key = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDM2MjAwNDg1NjQyQUMzOTYKUldTV3d5cGtoUVFnTnE2U1pHV0IwRjVvY1RZdFVqVVQ3NU1Ib1doOGpiekpVbmlnNnU2KzI1NnIK";
        let signature = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTV3d5cGtoUVFnTnFWUHZoQ0dHKzBwaHB2bHZlK2tUR3ZLcXFtUnpzdTNtd21hbVFzbWhwbEV3M2x1QzVRSjAvcGRtYkliRWxES05pUG0vWkJHR3FQN1ppdmpJM0poWXdVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3MjE1NDA0CWZpbGU6cG9saWN5Lmpzb24KR3VzVW9MaWdLV1hrMk0xTjVGaEJnRUVLcXV2K1lKQVl1N2FKR1RMSU9RTC9mSlg2Ukg5WnJHZCtqb3QyWTNoYzgyR2g2aStnT0R1UGkyNSsydDNFQ3c9PQo=";
        let payload = r#"{"version":"1.2.0","windows":{"requiredBelow":null,"recommendedBelow":null},"macos":{"requiredBelow":null,"recommendedBelow":null}}"#;
        assert!(verify(key, payload, signature).is_some());
        assert!(verify(key, &payload.replace("null", "true"), signature).is_none());
        assert!(!verify_update_policy(payload.into(), signature.into()));
    }
}
