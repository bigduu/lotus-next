//! One diagram per subprocess. No HTML, script evaluation or external SVG resources.
use base64::{Engine, engine::general_purpose::STANDARD};
use resvg::{tiny_skia, usvg};
use std::io::{self, Read};

fn render(source: &str) -> Option<String> {
    if source.trim().is_empty() || source.len() > 32768 || source.lines().count() > 400 {
        return None;
    }
    let svg = mermaid_rs_renderer::render_strict(source, Default::default()).ok()?;
    let mut options = usvg::Options::default();
    options.image_href_resolver = usvg::ImageHrefResolver {
        resolve_data: Box::new(|_, _, _| None),
        resolve_string: Box::new(|_, _| None),
    };
    options.font_family = "Helvetica".into();
    options.fontdb_mut().load_system_fonts();
    let tree = usvg::Tree::from_str(&svg, &options).ok()?;
    let (w, h) = (tree.size().width(), tree.size().height());
    let scale = 2.0f32.min(2400.0 / w.max(h));
    let mut pixels = tiny_skia::Pixmap::new((w * scale).ceil() as u32, (h * scale).ceil() as u32)?;
    pixels.fill(tiny_skia::Color::WHITE);
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(scale, scale),
        &mut pixels.as_mut(),
    );
    let png = pixels.encode_png().ok()?;
    (png.len() < 5_000_000).then(|| STANDARD.encode(png))
}
fn main() {
    let mut source = String::new();
    if io::stdin().take(32769).read_to_string(&mut source).is_ok() {
        if let Some(png) = render(&source) {
            println!("{png}");
            return;
        }
    }
    std::process::exit(1);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn draws_and_bounds() {
        for s in [
            "graph LR\nA[Lotus] --> B[Bamboo]",
            "sequenceDiagram\n Lotus->>Bamboo: Hello",
        ] {
            assert!(render(s).unwrap().starts_with("iVBORw0KGgo"));
        }
        assert!(render(&"abc".repeat(20000)).is_none());
        assert!(render("").is_none());
    }
}
