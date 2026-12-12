// Validates an XML document against an XML Schema with the JDK's own validator (T-513 tests):
// `java Validate.java <schema.xsd> <document.xml>` prints "valid" or fails with the reason.
import java.io.File;
import javax.xml.XMLConstants;
import javax.xml.transform.stream.StreamSource;
import javax.xml.validation.SchemaFactory;

public class Validate {
  public static void main(String[] args) throws Exception {
    var factory = SchemaFactory.newInstance(XMLConstants.W3C_XML_SCHEMA_NS_URI);
    var schema = factory.newSchema(new File(args[0]));
    schema.newValidator().validate(new StreamSource(new File(args[1])));
    System.out.println("valid");
  }
}
