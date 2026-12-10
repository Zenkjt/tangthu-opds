# Sleep Screen Renderer — Layout Fix Checkpoint

## Scope
- Extend the calendar/weather/countdown panel downward by 12 px.
- Move the two lower panels down by the same amount while preserving the bottom edge of the 480×800 canvas.
- Correct the book-information start position so its title no longer collides with the black section header.

## Geometry
- Calendar panel: 338 → 350 px.
- Lower panels top: 350 → 362 px.
- Lower panels height: 440 → 428 px.
- Lower panels bottom remains at y=790, leaving the existing 10 px bottom margin.

## Book information
- Book title/author now start 24 px below the section header, rather than at a fixed 35 px from panel top.
- The divider/progress/page block continues to flow after the title and author, so wrapped titles do not overlap the header.

## Validation
- Calendar model/layout test verifies the new geometry and unchanged bottom boundary.
- Browser-generated 480×800 BMP visual check remains required after committing and regenerating the preview.
