FROM maven:3.10.3-eclipse-temurin-25-alpine AS build
WORKDIR /app
COPY pom.xml ./
RUN mvn --batch-mode --no-transfer-progress dependency:go-offline
COPY src ./src
RUN mvn --batch-mode --no-transfer-progress package

FROM eclipse-temurin:25-jre-alpine
COPY --from=build /app/target/adapter.jar /adapter.jar
CMD ["java", "-Xmx192m", "-XX:TieredStopAtLevel=1", "-jar", "/adapter.jar"]
