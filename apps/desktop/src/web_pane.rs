//! A bot's page shown inside the window. The app draws its own interface, so the page is the system's web view laid
//! over the place the interface keeps for it: macOS's WKWebView, the engine Safari runs, placed by the rect that place
//! reports and hidden whenever the interface shows something else there. The view stays on the server's own address:
//! a link to anywhere else opens in the person's browser, as does a page asking for a new window.
//!
//! Elsewhere, and in a headless run, there is no view and pages open in the browser.

/// Whether a page can be shown inside the window now.
pub fn available() -> bool {
    imp::available()
}

/// Loads `url` into the view, which takes navigation only within `origin` (`scheme://host[:port]`). Shown once placed.
pub fn load(url: &str, origin: &str) -> bool {
    imp::load(url, origin)
}

/// Puts the view over `rect` (`[x, y, w, h]` in the view's points, from the window's top left) at UI zoom `zoom`.
pub fn place(rect: [f32; 4], zoom: f32) {
    imp::place(rect, zoom);
}

/// Shows or hides the view; hidden, it keeps its page, so coming back shows it as it was.
pub fn set_shown(shown: bool) {
    imp::set_shown(shown);
}

/// Loads the page again.
pub fn reload() {
    imp::reload();
}

/// Drops the view and its page.
pub fn close() {
    imp::close();
}

/// The `scheme://host[:port]` of an address, lower-cased; None for one without them.
pub fn origin_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let host = rest.split(['/', '?', '#']).next()?;
    let host = host.rsplit('@').next()?;
    (!scheme.is_empty() && !host.is_empty()).then(|| format!("{}://{}", scheme.to_ascii_lowercase(), host.to_ascii_lowercase()))
}

#[cfg(target_os = "macos")]
mod imp {
    use super::origin_of;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
    use objc2_app_kit::{NSApplication, NSView};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString, NSURL, NSURLRequest};
    use objc2_web_kit::{
        WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKUIDelegate, WKWebView, WKWebViewConfiguration,
        WKWindowFeatures,
    };
    use std::cell::RefCell;

    pub struct Ivars {
        origin: RefCell<String>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "LeafBotPageDelegate"]
        #[ivars = Ivars]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl WKNavigationDelegate for Delegate {
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            fn decide(&self, _web: &WKWebView, action: &WKNavigationAction, handler: &block2::DynBlock<dyn Fn(WKNavigationActionPolicy)>) {
                let url = address(action);
                let main_frame = unsafe { action.targetFrame() }.is_none_or(|f| unsafe { f.isMainFrame() });
                let ours = origin_of(&url).is_some_and(|o| o == *self.ivars().origin.borrow());
                if ours || url.starts_with("about:") || url.starts_with("blob:") || url.starts_with("data:") {
                    handler.call((WKNavigationActionPolicy::Allow,));
                    return;
                }
                if main_frame {
                    open_outside(&url);
                }
                handler.call((WKNavigationActionPolicy::Cancel,));
            }
        }

        unsafe impl WKUIDelegate for Delegate {
            #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
            fn new_window(
                &self,
                _web: &WKWebView,
                _config: &WKWebViewConfiguration,
                action: &WKNavigationAction,
                _features: &WKWindowFeatures,
            ) -> Option<Retained<WKWebView>> {
                open_outside(&address(action));
                None
            }
        }
    );

    fn address(action: &WKNavigationAction) -> String {
        unsafe { action.request().URL() }.and_then(|u| u.absoluteString()).map(|s| s.to_string()).unwrap_or_default()
    }

    fn open_outside(url: &str) {
        if url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:") {
            let _ = crate::system_open::open(url);
        }
    }

    struct Pane {
        view: Retained<WKWebView>,
        delegate: Retained<Delegate>,
        /// Window points, from the top left.
        rect: Option<[f64; 4]>,
        shown: bool,
    }

    thread_local! {
        static PANE: RefCell<Option<Pane>> = const { RefCell::new(None) };
    }

    fn content_view(mtm: MainThreadMarker) -> Option<Retained<NSView>> {
        let app = NSApplication::sharedApplication(mtm);
        let window = app.mainWindow().or_else(|| app.keyWindow()).or_else(|| app.windows().firstObject())?;
        window.contentView()
    }

    pub fn available() -> bool {
        !rune::is_headless() && MainThreadMarker::new().and_then(content_view).is_some()
    }

    pub fn load(url: &str, origin: &str) -> bool {
        let Some(mtm) = MainThreadMarker::new() else { return false };
        let Some(content) = content_view(mtm) else { return false };
        let Some(nsurl) = NSURL::URLWithString(&NSString::from_str(url)) else { return false };
        PANE.with_borrow_mut(|slot| {
            if slot.is_none() {
                let config = unsafe { WKWebViewConfiguration::new(mtm) };
                let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0));
                let view = unsafe { WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), frame, &config) };
                let delegate: Retained<Delegate> = {
                    let this = Delegate::alloc(mtm).set_ivars(Ivars { origin: RefCell::new(String::new()) });
                    unsafe { msg_send![super(this), init] }
                };
                unsafe {
                    view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
                    view.setUIDelegate(Some(ProtocolObject::from_ref(&*delegate)));
                }
                view.setHidden(true);
                content.addSubview(&view);
                *slot = Some(Pane { view, delegate, rect: None, shown: false });
            }
            let pane = slot.as_mut().unwrap();
            *pane.delegate.ivars().origin.borrow_mut() = origin.to_owned();
            unsafe { pane.view.loadRequest(&NSURLRequest::requestWithURL(&nsurl)) };
            // The place for it is where the last page stood until it reports otherwise.
            apply(pane);
        });
        true
    }

    fn apply(pane: &Pane) {
        let Some([x, y, w, h]) = pane.rect else {
            pane.view.setHidden(true);
            return;
        };
        if let Some(sup) = unsafe { pane.view.superview() } {
            let height = sup.bounds().size.height;
            // AppKit counts up from the bottom unless the view says it is flipped.
            let top = if sup.isFlipped() { y } else { height - y - h };
            pane.view.setFrame(NSRect::new(NSPoint::new(x, top), NSSize::new(w.max(0.0), h.max(0.0))));
        }
        pane.view.setHidden(!pane.shown);
    }

    pub fn place(rect: [f32; 4], zoom: f32) {
        let z = f64::from(zoom.max(0.1));
        PANE.with_borrow_mut(|slot| {
            if let Some(pane) = slot.as_mut() {
                pane.rect = Some(rect.map(|v| f64::from(v) * z));
                apply(pane);
            }
        });
    }

    pub fn set_shown(shown: bool) {
        PANE.with_borrow_mut(|slot| {
            if let Some(pane) = slot.as_mut()
                && pane.shown != shown
            {
                pane.shown = shown;
                apply(pane);
            }
        });
    }

    pub fn reload() {
        PANE.with_borrow(|slot| {
            if let Some(pane) = slot.as_ref() {
                unsafe { pane.view.reload() };
            }
        });
    }

    pub fn close() {
        PANE.with_borrow_mut(|slot| {
            if let Some(pane) = slot.take() {
                pane.view.removeFromSuperview();
            }
        });
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub fn available() -> bool {
        false
    }
    pub fn load(_url: &str, _origin: &str) -> bool {
        false
    }
    pub fn place(_rect: [f32; 4], _zoom: f32) {}
    pub fn set_shown(_shown: bool) {}
    pub fn reload() {}
    pub fn close() {}
}

#[cfg(test)]
mod tests {
    use super::origin_of;

    #[test]
    fn an_address_is_known_by_its_scheme_host_and_port() {
        assert_eq!(origin_of("https://Asistan.example.com/p/abc?x=1").as_deref(), Some("https://asistan.example.com"));
        assert_eq!(origin_of("http://127.0.0.1:7420/p/abc").as_deref(), Some("http://127.0.0.1:7420"));
        assert_eq!(origin_of("https://user@evil.example/p").as_deref(), Some("https://evil.example"));
        assert_eq!(origin_of("about:blank"), None);
    }
}
