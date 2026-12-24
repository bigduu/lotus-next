import { expect, test } from "vitest"
import { wordPreview } from "./wordPreview"

const documentXml = (body: string) =>
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '</w:body></w:document>'

test("Word preview only extracts visible text with paragraph and run breaks", () => {
  const xml = documentXml(
    "<w:p><w:r><w:t>Review &amp; </w:t><w:t>计划</w:t><w:tab/><w:t>1</w:t></w:r></w:p>" +
    "<w:del><w:t>deleted</w:t></w:del><w:moveFrom><w:t>moved</w:t></w:moveFrom>" +
    '<w:p><w:instrText>INCLUDETEXT</w:instrText><t xmlns="urn:foreign">hidden</t>' +
    "<w:t>2</w:t><w:br/><w:t>&lt;img&gt;</w:t></w:p>")
  expect(wordPreview(xml)).toBe("Review & 计划\t1\n2\n<img>")
  expect(wordPreview(xml.replace("http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main"))).toBe("Review & 计划\t1\n2\n<img>")
})

test("rejects malformed, empty, non-Word and active XML", () => {
  const xml = documentXml("<w:t>content</w:t>")
  for (const invalid of [xml.slice(0, -3), documentXml(""), "<html>bad</html>",
    "<!DOCTYPE document>" + xml, '<?xml-stylesheet href="a"?>' + xml, xml.replace("2006", "2024")]) {
    expect(wordPreview(invalid)).toBeNull()
  }
})
