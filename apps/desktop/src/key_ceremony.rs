//! A site's security-key request from a bot's computer, run on a key plugged into this machine (USB, through CTAP). The
//! computer's browser gives the page's options as WebAuthn's JSON form and takes back what `PublicKeyCredential.toJSON()`
//! gives; between the two this does what a browser does itself: it writes the client data with the origin the browser
//! named (the server checked it against the relying party), hands its hash to the key, and puts the key's answer into
//! that JSON form. Only keys answer: there is no built-in authenticator (Touch ID) a program outside a browser may use
//! for any site.
//!
//! The library hands back the key's authenticator data parsed, not as the bytes the key signed, and writing it out
//! again need not give those bytes (it keeps three extensions and re-encodes the public key). So nothing signed over it
//! is passed on unless the bytes are sure to be the same: a new credential always comes with no attestation (as
//! WebAuthn lets a browser do), and a sign-in whose data carries extensions is refused.

use authenticator::authenticatorservice::{AuthenticatorService, RegisterArgs, SignArgs};
use authenticator::crypto::COSEAlgorithm;
use authenticator::ctap2::attestation::{AAGuid, AttestationStatement, AuthenticatorDataFlags};
use authenticator::ctap2::server::{
    AuthenticationExtensionsClientInputs, PublicKeyCredentialDescriptor, PublicKeyCredentialParameters, PublicKeyCredentialUserEntity,
    RelyingParty, ResidentKeyRequirement, Transport, UserVerificationRequirement,
};
use authenticator::errors::AuthenticatorError;
use authenticator::statecallback::StateCallback;
use authenticator::{Pin, StatusPinUv, StatusUpdate};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use protocol::computer::{KeyCeremony, KeyError, KeyRequest};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::mpsc::{Sender, channel};

/// What the key needs of the person while it runs.
pub enum Progress {
    /// Plug the key in, or touch it.
    Touch,
    /// The key wants its PIN; `wrong` after a PIN it refused, with the tries it has left when it says.
    Pin { give: Sender<Pin>, wrong: bool, tries: Option<u8> },
}

/// The page's answer: the credential as JSON, or the error the page is given.
pub type Outcome = Result<String, KeyError>;

/// A request running on the key; dropping it does not stop it, `cancel` does.
pub struct Running {
    service: AuthenticatorService,
}

impl Running {
    pub fn cancel(&mut self) {
        let _ = self.service.cancel();
    }
}

fn error(name: &str, message: impl Into<String>) -> KeyError {
    KeyError { name: name.to_owned(), message: message.into() }
}

fn refused(message: impl Into<String>) -> KeyError {
    error("NotAllowedError", message)
}

/// Starts the request on whichever key is plugged in (or plugged in while it waits). `progress` hears what the key
/// needs of the person and `done` the page's answer, both on threads of their own.
pub fn start(
    request: &KeyRequest,
    progress: impl Fn(Progress) + Send + 'static,
    done: impl FnOnce(Outcome) + Send + 'static,
) -> Result<Running, KeyError> {
    let prepared = prepare(request)?;
    let mut service = AuthenticatorService::new().map_err(|e| refused(format!("No security keys can be reached: {e}")))?;
    service.add_u2f_usb_hid_platform_transports();
    let (status, heard) = channel::<StatusUpdate>();
    std::thread::spawn(move || {
        while let Ok(update) = heard.recv() {
            match update {
                StatusUpdate::PresenceRequired | StatusUpdate::SelectDeviceNotice => progress(Progress::Touch),
                StatusUpdate::PinUvError(StatusPinUv::PinRequired(give)) => progress(Progress::Pin { give, wrong: false, tries: None }),
                StatusUpdate::PinUvError(StatusPinUv::InvalidPin(give, tries)) => progress(Progress::Pin { give, wrong: true, tries }),
                _ => {}
            }
        }
    });
    let client_data = prepared.client_data.clone();
    let started = match prepared.ceremony {
        Ceremony::Create { args, cred_props } => {
            let callback = StateCallback::new(Box::new(move |result: authenticator::Result<authenticator::RegisterResult>| {
                done(result.map_err(failed).and_then(|r| created(r, &client_data, cred_props)));
            }));
            service.register(prepared.timeout_ms, args, status, callback)
        }
        Ceremony::Get { args, only } => {
            let callback = StateCallback::new(Box::new(move |result: authenticator::Result<authenticator::SignResult>| {
                done(result.map_err(failed).and_then(|r| signed(r, &client_data, only.as_deref())));
            }));
            service.sign(prepared.timeout_ms, args, status, callback)
        }
    };
    started.map_err(failed)?;
    Ok(Running { service })
}

enum Ceremony {
    Create { args: RegisterArgs, cred_props: bool },
    /// `only`: the one credential the page allowed, for a key that does not name the credential it signed with.
    Get { args: SignArgs, only: Option<Vec<u8>> },
}

struct Prepared {
    client_data: Vec<u8>,
    timeout_ms: u64,
    ceremony: Ceremony,
}

/// The client data, as WebAuthn lays it out: its first members in this order, so a site that checks the bytes finds
/// what a browser writes.
fn client_data(kind: KeyCeremony, challenge: &str, origin: &str, cross_origin: bool) -> Vec<u8> {
    let kind = match kind {
        KeyCeremony::Create => "webauthn.create",
        KeyCeremony::Get => "webauthn.get",
    };
    let s = |v: &str| serde_json::to_string(v).unwrap_or_default();
    format!(r#"{{"type":{},"challenge":{},"origin":{},"crossOrigin":{cross_origin}}}"#, s(kind), s(challenge), s(origin)).into_bytes()
}

fn bytes(v: &Value, what: &str) -> Result<Vec<u8>, KeyError> {
    let text = v.as_str().ok_or_else(|| error("NotAllowedError", format!("The page gave no {what}.")))?;
    B64.decode(text.trim_end_matches('=')).map_err(|_| error("NotAllowedError", format!("The page's {what} is not base64url.")))
}

fn descriptors(list: Option<&Value>) -> Result<Vec<PublicKeyCredentialDescriptor>, KeyError> {
    let Some(list) = list.and_then(Value::as_array) else { return Ok(Vec::new()) };
    list.iter()
        .filter(|c| c.get("type").and_then(Value::as_str).is_none_or(|t| t == "public-key"))
        .map(|c| {
            let transports = c
                .get("transports")
                .and_then(Value::as_array)
                .map(|t| {
                    t.iter()
                        .filter_map(|t| match t.as_str()? {
                            "usb" => Some(Transport::USB),
                            "nfc" => Some(Transport::NFC),
                            "ble" => Some(Transport::BLE),
                            _ => None,
                        })
                        .collect()
                })
                .unwrap_or_default();
            Ok(PublicKeyCredentialDescriptor { id: bytes(&c["id"], "credential id")?, transports })
        })
        .collect()
}

fn verification(v: Option<&Value>) -> UserVerificationRequirement {
    match v.and_then(Value::as_str) {
        Some("required") => UserVerificationRequirement::Required,
        Some("discouraged") => UserVerificationRequirement::Discouraged,
        _ => UserVerificationRequirement::Preferred,
    }
}

fn prepare(r: &KeyRequest) -> Result<Prepared, KeyError> {
    let o: Value = serde_json::from_str(&r.options).map_err(|_| error("NotAllowedError", "The page's options are not JSON."))?;
    let challenge = o.get("challenge").and_then(Value::as_str).ok_or_else(|| error("NotAllowedError", "The page gave no challenge."))?;
    bytes(o.get("challenge").unwrap_or(&Value::Null), "challenge")?;
    let cross_origin = o
        .pointer("/extensions/remoteDesktopClientOverride/sameOriginWithAncestors")
        .and_then(Value::as_bool)
        .is_some_and(|same| !same);
    let client_data = client_data(r.kind, challenge, &r.origin, cross_origin);
    let hash: [u8; 32] = Sha256::digest(&client_data).into();
    // Browsers keep a request between half a minute and ten minutes, whatever the page asks.
    let timeout_ms = o.get("timeout").and_then(Value::as_u64).unwrap_or(180_000).clamp(30_000, 600_000);
    let ceremony = match r.kind {
        KeyCeremony::Create => {
            let selection = o.get("authenticatorSelection");
            if selection.and_then(|s| s.get("authenticatorAttachment")).and_then(Value::as_str) == Some("platform") {
                return Err(refused("The site asked for this device's own authenticator; only a security key can be used here."));
            }
            let resident = match selection.and_then(|s| s.get("residentKey")).and_then(Value::as_str) {
                Some("required") => ResidentKeyRequirement::Required,
                Some("preferred") => ResidentKeyRequirement::Preferred,
                Some(_) => ResidentKeyRequirement::Discouraged,
                None if selection.and_then(|s| s.get("requireResidentKey")).and_then(Value::as_bool) == Some(true) => {
                    ResidentKeyRequirement::Required
                }
                None => ResidentKeyRequirement::Discouraged,
            };
            let user = o.get("user").unwrap_or(&Value::Null);
            let mut params: Vec<PublicKeyCredentialParameters> = o
                .get("pubKeyCredParams")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter(|p| p.get("type").and_then(Value::as_str).is_none_or(|t| t == "public-key"))
                        .filter_map(|p| COSEAlgorithm::try_from(p.get("alg")?.as_i64()?).ok())
                        .map(|alg| PublicKeyCredentialParameters { alg })
                        .collect()
                })
                .unwrap_or_default();
            if o.get("pubKeyCredParams").and_then(Value::as_array).is_some_and(|l| l.is_empty()) {
                // WebAuthn: an empty list means the two algorithms every key knows.
                params = vec![PublicKeyCredentialParameters { alg: COSEAlgorithm::ES256 }, PublicKeyCredentialParameters { alg: COSEAlgorithm::RS256 }];
            }
            if params.is_empty() {
                return Err(error("NotSupportedError", "None of the site's algorithms is one a security key knows."));
            }
            let cred_props = o.pointer("/extensions/credProps").and_then(Value::as_bool) == Some(true);
            let args = RegisterArgs {
                client_data_hash: hash,
                relying_party: RelyingParty {
                    id: r.rp_id.clone(),
                    name: o.pointer("/rp/name").and_then(Value::as_str).map(str::to_owned),
                },
                origin: r.origin.clone(),
                user: PublicKeyCredentialUserEntity {
                    id: bytes(user.get("id").unwrap_or(&Value::Null), "user id")?,
                    name: user.get("name").and_then(Value::as_str).map(str::to_owned),
                    display_name: user.get("displayName").and_then(Value::as_str).map(str::to_owned),
                },
                pub_cred_params: params,
                exclude_list: descriptors(o.get("excludeCredentials"))?,
                user_verification_req: verification(selection.and_then(|s| s.get("userVerification"))),
                resident_key_req: resident,
                extensions: AuthenticationExtensionsClientInputs { cred_props: cred_props.then_some(true), ..Default::default() },
                pin: None,
                use_ctap1_fallback: false,
            };
            Ceremony::Create { args, cred_props }
        }
        KeyCeremony::Get => {
            let allow_list = descriptors(o.get("allowCredentials"))?;
            let only = match allow_list.as_slice() {
                [one] => Some(one.id.clone()),
                _ => None,
            };
            let args = SignArgs {
                client_data_hash: hash,
                origin: r.origin.clone(),
                relying_party_id: r.rp_id.clone(),
                allow_list,
                user_verification_req: verification(o.get("userVerification")),
                user_presence_req: true,
                extensions: AuthenticationExtensionsClientInputs {
                    app_id: o.pointer("/extensions/appid").and_then(Value::as_str).map(str::to_owned),
                    ..Default::default()
                },
                pin: None,
                use_ctap1_fallback: false,
            };
            Ceremony::Get { args, only }
        }
    };
    Ok(Prepared { client_data, timeout_ms, ceremony })
}

/// The page's error for what the key or its library said.
fn failed(e: AuthenticatorError) -> KeyError {
    match e {
        AuthenticatorError::CredentialExcluded => error("InvalidStateError", "This security key is already registered with the site."),
        AuthenticatorError::UnsupportedOption(_) => error("NotSupportedError", "The security key cannot do what the site asked."),
        AuthenticatorError::CancelledByUser => refused("The request was cancelled."),
        AuthenticatorError::PinError(pin) => refused(format!("The security key's PIN: {pin}")),
        other => refused(format!("The security key did not answer: {other}")),
    }
}

/// The new credential, with no attestation whatever the page asked: the key's statement signs its authenticator data,
/// which cannot be passed on as the key wrote it (see the top). Nothing then signs that data, and the make of the key
/// stays the owner's.
fn created(result: authenticator::RegisterResult, client_data: &[u8], cred_props: bool) -> Outcome {
    let mut att = result.att_obj;
    att.att_stmt = AttestationStatement::None;
    if let Some(data) = att.auth_data.credential_data.as_mut() {
        data.aaguid = AAGuid([0; 16]);
    }
    // Extensions the library did not keep would be written as an empty map under this flag.
    if !att.auth_data.extensions.has_some() {
        att.auth_data.flags.remove(AuthenticatorDataFlags::EXTENSION_DATA);
    }
    let data = att.auth_data.credential_data.as_ref().ok_or_else(|| refused("The security key made no credential."))?;
    let id = B64.encode(&data.credential_id);
    let key = &data.credential_public_key;
    let mut response = json!({
        "clientDataJSON": B64.encode(client_data),
        "attestationObject": B64.encode(serde_cbor::to_vec(&att).map_err(|e| refused(format!("The key's answer could not be read: {e}")))?),
        "authenticatorData": B64.encode(att.auth_data.to_vec()),
        "transports": ["usb"],
        "publicKeyAlgorithm": key.alg as i64,
    });
    if let (Ok(spki), Some(map)) = (key.der_spki(), response.as_object_mut()) {
        map.insert("publicKey".to_owned(), json!(B64.encode(spki)));
    }
    let mut extensions = json!({});
    if cred_props && let Some(props) = result.extensions.cred_props && let Some(map) = extensions.as_object_mut() {
        map.insert("credProps".to_owned(), json!({"rk": props.rk}));
    }
    Ok(json!({
        "id": id,
        "rawId": id,
        "type": "public-key",
        "authenticatorAttachment": "cross-platform",
        "clientExtensionResults": extensions,
        "response": response,
    })
    .to_string())
}

fn signed(result: authenticator::SignResult, client_data: &[u8], only: Option<&[u8]>) -> Outcome {
    let a = result.assertion;
    // The signature covers the authenticator data: with extensions in it, the data written out again may not be what
    // the key signed. None were asked for, so a key that adds some is refused rather than sending a broken signature.
    if a.auth_data.flags.contains(AuthenticatorDataFlags::EXTENSION_DATA) {
        return Err(error("NotSupportedError", "The security key answered with data this app cannot pass on unchanged."));
    }
    let credential = a.credentials.map(|c| c.id).or_else(|| only.map(<[u8]>::to_vec)).ok_or_else(|| refused("The security key did not say which credential it used."))?;
    let id = B64.encode(&credential);
    let mut response = json!({
        "clientDataJSON": B64.encode(client_data),
        "authenticatorData": B64.encode(a.auth_data.to_vec()),
        "signature": B64.encode(&a.signature),
    });
    // Chrome takes no `null` here: a key that names no user leaves the member out.
    if let (Some(user), Some(map)) = (a.user.filter(|u| !u.id.is_empty()), response.as_object_mut()) {
        map.insert("userHandle".to_owned(), json!(B64.encode(&user.id)));
    }
    let mut extensions = json!({});
    if let Some(app_id) = result.extensions.app_id && let Some(map) = extensions.as_object_mut() {
        map.insert("appid".to_owned(), json!(app_id));
    }
    Ok(json!({
        "id": id,
        "rawId": id,
        "type": "public-key",
        "authenticatorAttachment": "cross-platform",
        "clientExtensionResults": extensions,
        "response": response,
    })
    .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(kind: KeyCeremony, options: Value) -> KeyRequest {
        KeyRequest { id: 1, kind, origin: "https://login.example.com".into(), rp_id: "example.com".into(), options: options.to_string() }
    }

    #[test]
    fn the_client_data_is_laid_out_as_a_browser_writes_it() {
        let data = client_data(KeyCeremony::Get, "AAEC", "https://example.com", false);
        assert_eq!(String::from_utf8(data).unwrap(), r#"{"type":"webauthn.get","challenge":"AAEC","origin":"https://example.com","crossOrigin":false}"#);
    }

    #[test]
    fn a_create_takes_the_pages_user_algorithms_and_exclusions() {
        let r = request(
            KeyCeremony::Create,
            json!({"rp": {"id": "example.com", "name": "Ex"}, "user": {"id": "AQID", "name": "u", "displayName": "U"},
                   "challenge": "AAAA", "pubKeyCredParams": [{"type": "public-key", "alg": -7}, {"type": "public-key", "alg": 12345}],
                   "excludeCredentials": [{"type": "public-key", "id": "BAUG", "transports": ["usb", "hybrid"]}],
                   "authenticatorSelection": {"residentKey": "required", "userVerification": "required"},
                   "extensions": {"remoteDesktopClientOverride": {"origin": "https://login.example.com", "sameOriginWithAncestors": true}}}),
        );
        let p = prepare(&r).unwrap();
        let Ceremony::Create { args, .. } = p.ceremony else { panic!("not a create") };
        assert_eq!(args.user.id, vec![1, 2, 3]);
        assert_eq!(args.pub_cred_params.len(), 1, "an algorithm no key knows is left out");
        assert_eq!(args.exclude_list[0].id, vec![4, 5, 6]);
        assert_eq!(args.exclude_list[0].transports, vec![Transport::USB]);
        assert_eq!(args.resident_key_req, ResidentKeyRequirement::Required);
        assert_eq!(args.user_verification_req, UserVerificationRequirement::Required);
        assert_eq!(args.relying_party.id, "example.com");
        assert_eq!(args.client_data_hash, <[u8; 32]>::from(Sha256::digest(&p.client_data)));
        assert!(String::from_utf8(p.client_data).unwrap().contains(r#""origin":"https://login.example.com","crossOrigin":false"#));
    }

    #[test]
    fn a_page_in_a_frame_of_another_site_is_cross_origin() {
        let r = request(
            KeyCeremony::Get,
            json!({"challenge": "AAAA", "extensions": {"remoteDesktopClientOverride": {"origin": "https://login.example.com", "sameOriginWithAncestors": false}}}),
        );
        assert!(String::from_utf8(prepare(&r).unwrap().client_data).unwrap().ends_with(r#""crossOrigin":true}"#));
    }

    #[test]
    fn a_get_with_one_allowed_credential_remembers_it() {
        let r = request(KeyCeremony::Get, json!({"challenge": "AAAA", "rpId": "example.com", "allowCredentials": [{"type": "public-key", "id": "CQkJ"}]}));
        let Ceremony::Get { args, only } = prepare(&r).unwrap().ceremony else { panic!("not a get") };
        assert_eq!(only, Some(vec![9, 9, 9]));
        assert_eq!(args.relying_party_id, "example.com");
        assert!(args.user_presence_req);
    }

    #[test]
    fn a_made_credential_comes_back_in_the_form_chrome_took() {
        // A credential Chrome 158 took through the computer's extension (a P-256 key, "none" attestation).
        let att = "o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YViUo3mm9u6vuaVeN4wRgDTidR5oL6ufLTCrE9ISVYbOGUdBAAAAAAAAAAAAAAAAAAAAAAAAAAAAEED3_FhsHNHRFV2VkwhUXYqlAQIDJiABIVggDavbMnvri1QfOS4IN2s_BR6bDfLDqYRsszdh32cqQ4giWCDURpFSeG_8H_y3KPYzan1a9t-IinskDr71U9Mlv5e1fg";
        let att_obj: authenticator::AttestationObject = serde_cbor::from_slice(&B64.decode(att).unwrap()).unwrap();
        let result = authenticator::RegisterResult {
            att_obj,
            attachment: authenticator::ctap2::server::AuthenticatorAttachment::CrossPlatform,
            extensions: Default::default(),
        };
        let json: Value = serde_json::from_str(&created(result, b"{}", false).unwrap()).unwrap();
        assert_eq!(json["id"], "QPf8WGwc0dEVXZWTCFRdig");
        assert_eq!(json["rawId"], json["id"]);
        assert_eq!(json["response"]["attestationObject"], att, "the same bytes as before");
        assert_eq!(json["response"]["publicKeyAlgorithm"], -7);
        assert!(json["response"]["publicKey"].as_str().is_some_and(|k| k.starts_with("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE")));
        assert!(json["response"].get("userHandle").is_none());
    }

    fn assertion(flags: AuthenticatorDataFlags) -> authenticator::SignResult {
        authenticator::SignResult {
            assertion: authenticator::Assertion {
                credentials: None,
                auth_data: authenticator::ctap2::attestation::AuthenticatorData {
                    rp_id_hash: authenticator::ctap2::server::RpIdHash([7; 32]),
                    flags,
                    counter: 5,
                    credential_data: None,
                    extensions: Default::default(),
                },
                signature: vec![1, 2, 3],
                user: None,
            },
            attachment: authenticator::ctap2::server::AuthenticatorAttachment::CrossPlatform,
            extensions: Default::default(),
        }
    }

    #[test]
    fn a_sign_in_passes_on_the_bytes_the_key_signed_or_nothing() {
        let plain: Value = serde_json::from_str(&signed(assertion(AuthenticatorDataFlags::USER_PRESENT), b"{}", Some(&[9])).unwrap()).unwrap();
        let mut expected = vec![7u8; 32];
        expected.extend([0x01, 0, 0, 0, 5]);
        assert_eq!(plain["response"]["authenticatorData"], B64.encode(&expected));
        assert_eq!(plain["id"], B64.encode([9]));
        let with_extensions = assertion(AuthenticatorDataFlags::USER_PRESENT | AuthenticatorDataFlags::EXTENSION_DATA);
        assert_eq!(signed(with_extensions, b"{}", Some(&[9])).err().unwrap().name, "NotSupportedError");
    }

    #[test]
    fn a_platform_only_create_and_a_bad_challenge_are_refused() {
        let platform = request(
            KeyCeremony::Create,
            json!({"rp": {"id": "example.com"}, "user": {"id": "AQ"}, "challenge": "AAAA", "pubKeyCredParams": [],
                   "authenticatorSelection": {"authenticatorAttachment": "platform"}}),
        );
        assert_eq!(prepare(&platform).err().unwrap().name, "NotAllowedError");
        let bad = request(KeyCeremony::Get, json!({"challenge": "not base64!"}));
        assert_eq!(prepare(&bad).err().unwrap().name, "NotAllowedError");
    }
}
