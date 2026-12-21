//! A graph drawn by the core as SVG becomes PNG. Pictures of nodes (`assets/…`) are read from the project folder;
//! text uses the fonts of the system.

use std::path::Path;

use resvg::{tiny_skia, usvg};

/// Larger pictures are scaled down to this many pixels on the longer side.
const MAX_SIDE: f32 = 8000.0;

pub fn svg_to_png(svg: &str, project: &Path) -> Result<(Vec<u8>, u32, u32), String> {
    let options = usvg::Options {
        resources_dir: Some(project.to_path_buf()),
        font_family: "Segoe UI".to_owned(),
        languages: vec!["ru".to_owned(), "en".to_owned()],
        ..usvg::Options::default()
    };
    let fonts = usvg::FontdbResolver::system();
    let resolvers = usvg::Resolvers {
        font: &fonts,
        ..usvg::Resolvers::default()
    };
    let tree = usvg::Tree::from_str(svg, &options, &resolvers).map_err(|e| e.to_string())?;
    let size = tree.size();
    let scale = (MAX_SIDE / size.width().max(size.height())).min(1.0);
    let width = (size.width() * scale).ceil().max(1.0) as u32;
    let height = (size.height() * scale).ceil().max(1.0) as u32;
    let mut pixmap = tiny_skia::Pixmap::new(width, height).ok_or("the picture is too large")?;
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    let png = pixmap.encode_png().map_err(|e| e.to_string())?;
    Ok((png, width, height))
}
