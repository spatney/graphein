A chart should say what it shows to someone who can't see it. Graphein does most of this without being asked.

## What is there already

- Every chart has a description in words, written from its type, its title and its data.
- A chart is one stop for the Tab key. The arrow keys move from point to point and each is read out, Enter selects it, and Escape leaves.
- Screen readers get the values as a table too.
- Tables are real tables, with headers that sort from the keyboard.

## What you can add

Set `description` when you know the point of the chart better than a summary can. It takes the place of the generated text.

![Its description names the regions below target](alt-text)

`summarize(spec)` returns the generated sentence by itself, for a caption or an email.

## What the report checks

It warns about text and marks that are hard to tell from their background, labels that overlap, and legends that don't fit. The [report codes](/reference/report) say what to do about each. The `colorblind` palette is a safe choice where series are told apart by color.
